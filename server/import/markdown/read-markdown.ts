// Reads a received Markdown file into a Ductura document v4 (UVOZ-TEX-MD-SRV).
// Parser: unified with remark-parse, remark-gfm (tables, footnotes) and
// remark-math (formulas), all MIT; no Pandoc. The parser only builds a syntax
// tree: nothing in the file is run, opened or fetched, and a link or image
// address stays text (K6 to K8). Raw HTML is not read (counted as ignored).
// Order as in the other readers: size, format, then the document, then the
// content bound (L2); the first failure is the answer, a code of the contract.
import { unified } from "unified";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";

import type { ImportReadLimitsV1, ImportReadRejectCode } from "../../contracts/index.ts";
import {
  buildDocument,
  decodeTextFile,
  type BuildOptions,
  type IrBlock,
  type IrInline,
  type TextImportRead,
} from "../text/index.ts";

type MdNode = {
  readonly type: string;
  readonly children?: readonly MdNode[];
  readonly value?: string;
  readonly depth?: number;
  readonly ordered?: boolean;
  readonly url?: string;
  readonly alt?: string | null;
  readonly lang?: string | null;
  readonly identifier?: string;
  readonly align?: readonly unknown[];
};

export type MarkdownRead =
  TextImportRead | { readonly ok: false; readonly code: ImportReadRejectCode };

/** Nesting of lists and quotes read; deeper is refused, never flattened silently. */
const MAX_DEPTH = 40;
// One or more pandoc-style citations in brackets: [@key], [@a, p. 5; @b].
const CITATION_GROUP = /\[(@[^\]\s;,][^\];]*(?:;\s*@[^\]\s;,][^\];]*)*)\]/g;
const CITATION_PART = /^@([A-Za-z0-9_][\w:.#$%&+?<>~/-]*)(?:,\s*(.+))?$/;

class TooDeep extends Error {}

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

type Flags = {
  bold?: boolean;
  italic?: boolean;
  href?: string | undefined;
};

function plain(node: MdNode): string {
  if (node.value !== undefined) return node.value;
  return (node.children ?? []).map(plain).join("");
}

export function readMarkdown(
  bytes: Uint8Array,
  limits: ImportReadLimitsV1,
  options: BuildOptions = {},
): MarkdownRead {
  const decoded = decodeTextFile(bytes, limits);
  if (!decoded.ok) return decoded;
  let root: MdNode;
  try {
    root = processor.parse(decoded.text) as unknown as MdNode;
  } catch {
    return { ok: false, code: "PACKAGE_INVALID" };
  }

  const notes = new Map<string, string>();
  const collectNotes = (node: MdNode) => {
    for (const child of node.children ?? []) {
      if (child.type === "footnoteDefinition" && child.identifier !== undefined) {
        notes.set(
          child.identifier,
          (child.children ?? []).map(plain).join(" ").replace(/\s+/g, " ").trim(),
        );
      }
    }
  };
  collectNotes(root);

  const blocks: IrBlock[] = [];
  let ignored = 0;

  const textRuns = (value: string, flags: Flags): IrInline[] => {
    const runs: IrInline[] = [];
    let last = 0;
    for (const match of value.matchAll(CITATION_GROUP)) {
      const parts = match[1]!.split(";").map((part) => CITATION_PART.exec(part.trim()));
      if (parts.some((part) => part === null)) continue;
      if (match.index > last)
        runs.push({ k: "text", text: value.slice(last, match.index), ...flags });
      parts.forEach((part, i) => {
        if (i > 0) runs.push({ k: "text", text: " ", ...flags });
        runs.push({
          k: "cite",
          key: part![1]!,
          ...(part![2] === undefined ? {} : { locator: part![2] }),
        });
      });
      last = match.index + match[0].length;
    }
    if (last < value.length) runs.push({ k: "text", text: value.slice(last), ...flags });
    return runs;
  };

  const inline = (nodes: readonly MdNode[], flags: Flags): IrInline[] =>
    nodes.flatMap((node): IrInline[] => {
      switch (node.type) {
        case "text":
          return textRuns(node.value ?? "", flags);
        case "strong":
          return inline(node.children ?? [], { ...flags, bold: true });
        case "emphasis":
          return inline(node.children ?? [], { ...flags, italic: true });
        case "delete":
          return inline(node.children ?? [], flags);
        case "link":
          return inline(node.children ?? [], { ...flags, href: node.url });
        case "inlineCode":
          return [{ k: "text", text: node.value ?? "", ...flags }];
        case "inlineMath":
          return [{ k: "math", tex: node.value ?? "" }];
        case "break":
          return [{ k: "text", text: " ", ...flags }];
        case "image":
          return [{ k: "image" }];
        case "footnoteReference": {
          const note = notes.get(node.identifier ?? "");
          return note === undefined || note === "" ? [] : [{ k: "note", text: note }];
        }
        case "html":
          ignored += 1;
          return [];
        default:
          return inline(node.children ?? [], flags);
      }
    });

  const walk = (
    nodes: readonly MdNode[],
    depth: number,
    list?: { ordered: boolean; level: number },
  ) => {
    if (depth > MAX_DEPTH) throw new TooDeep();
    for (const node of nodes) {
      switch (node.type) {
        case "heading":
          blocks.push({
            k: "heading",
            level: node.depth ?? 1,
            inline: inline(node.children ?? [], {}),
          });
          break;
        case "paragraph": {
          const children = node.children ?? [];
          const only = children.length === 1 ? children[0]! : undefined;
          if (list === undefined && only?.type === "image") {
            blocks.push({ k: "image", ...(only.alt ? { title: only.alt } : {}) });
          } else if (list !== undefined) {
            blocks.push({
              k: "item",
              ordered: list.ordered,
              level: list.level,
              inline: inline(children, {}),
            });
          } else blocks.push({ k: "para", inline: inline(children, {}) });
          break;
        }
        case "blockquote": {
          const start = blocks.length;
          walk(node.children ?? [], depth + 1);
          for (let i = start; i < blocks.length; i += 1) {
            const block = blocks[i]!;
            if (block.k === "para") blocks[i] = { k: "quote", inline: block.inline };
          }
          break;
        }
        case "list":
          for (const item of node.children ?? []) {
            const level = list === undefined ? 0 : list.level + 1;
            walk(item.children ?? [], depth + 1, { ordered: node.ordered === true, level });
          }
          break;
        case "code":
          blocks.push({
            k: "code",
            text: node.value ?? "",
            ...(node.lang ? { language: node.lang } : {}),
          });
          break;
        case "math":
          blocks.push({ k: "formula", tex: node.value ?? "" });
          break;
        case "table": {
          const rows = (node.children ?? []).map((row) =>
            (row.children ?? []).map((cell) => plain(cell)),
          );
          blocks.push({ k: "table", rows, header: true });
          break;
        }
        case "footnoteDefinition":
        case "definition":
          break;
        case "html":
        case "thematicBreak":
        case "yaml":
          ignored += 1;
          break;
        default:
          if (node.children !== undefined) walk(node.children, depth + 1, list);
          else ignored += 1;
      }
    }
  };

  try {
    walk(root.children ?? [], 0);
  } catch (error) {
    if (error instanceof TooDeep) return { ok: false, code: "CONTENT_TOO_LARGE" };
    throw error;
  }
  return buildDocument({ blocks, ignored }, options);
}
