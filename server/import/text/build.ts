// Builds a document v4 from the blocks a text reader found (UVOZ-TEX-MD-SRV;
// contract docs/contracts/document-schema-v4.md, ADR import-manifest-v2 §5).
// Every text of the content carries the mark `imported` (v4 §3.1). What the
// content cannot hold is left out and counted by kind, never cut silently:
// the closed kinds of the manifest (images, tables, equations, footnotes) go
// into `omitted`, everything else into the reader's `ignored` count. Only
// kinds and numbers leave this module, never the text that was left out.
import {
  bounded,
  type CanonicalDocumentV4,
  canonicalizeJcs,
  CODE_LANGUAGES,
  type CodeLanguage,
  type DocumentNodeV4,
  type DocumentSource,
  type InlineNodeV4,
  isAllowedText,
  isAllowedTrimmedText,
  type MarkV4,
  MAX_EVIDENCE_SEGMENT_BYTES,
  MAX_FIGURE_TEXT_CODE_POINTS,
  MAX_FOOTNOTE_TEXT_CODE_POINTS,
  MAX_FORMULA_TEX_CODE_POINTS,
  MAX_TABLE_CELL_CODE_POINTS,
  MAX_TABLE_CELLS,
  newNodeId,
  nfcOf,
  type SourceId,
  type TextNodeV4,
  TextOutOfBounds,
  validateDocumentV4,
} from "../../domain/index.ts";
import {
  IMPORT_OMITTED_KINDS_V2,
  type ImportOmittedKindV2,
  type ImportOmittedV2,
} from "../../contracts/index.ts";

import type { IrBlock, IrInline, IrResult } from "./ir.ts";

/** Most code points of an inline formula (document v4 §4.1). */
const MAX_INLINE_FORMULA_CODE_POINTS = 1000;
const MAX_LIST_LEVEL = 2;
const MAX_HEADING_LEVEL = 3;
const LINK_PATTERN = /^(?:https?:\/\/|mailto:)[\u0021-\u007e]+$/;
const MAX_LINK_LENGTH = 2048;
const CODE_LANGUAGE_ALIASES: ReadonlyMap<string, CodeLanguage> = new Map([
  ["js", "javascript"],
  ["ts", "typescript"],
  ["c#", "csharp"],
  ["cs", "csharp"],
  ["sh", "bash"],
  ["shell", "bash"],
  ["golang", "go"],
  ["rs", "rust"],
  ["kt", "kotlin"],
  ["asm", "assembly"],
  ["py", "python"],
  ["python3", "python"],
  ["htm", "html"],
  ["cpp", "c"],
]);
/** A valid id that only stands in while a table is checked; never in the content. */
const CHECK_ID = "00000000-0000-4000-8000-000000000000";

export type BuildOptions = {
  readonly uuid?: () => string;
  /**
   * Bibliography of the work, when the caller has one: a citation key that is
   * found here becomes a citation of that source, any other key stays text.
   */
  readonly sources?: ReadonlyMap<string, DocumentSource>;
};

export type TextImportRead =
  | {
      readonly ok: true;
      readonly content: CanonicalDocumentV4;
      /** JCS of the content: the text whose SHA-256 is `contentSha256`. */
      readonly contentCanonical: string;
      readonly omitted: ImportOmittedV2[];
      /** Syntax with no counterpart in the document, counted only. */
      readonly ignored: number;
      /** Citation keys no source of the work answers to; kept as text `[key]`. */
      readonly unresolvedCitations: string[];
    }
  | { readonly ok: false; readonly code: "CONTENT_TOO_LARGE" | "PACKAGE_INVALID" };

class OutputTooLarge extends Error {}

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

/** Text the document accepts: NFC, every white space or control run one space, no edge spaces. */
export function cleanText(value: string): string {
  let out = "";
  for (const char of nfcOf(value)) {
    if (/\s/u.test(char) || !isAllowedText(char, 1)) {
      // A forbidden code point (control, line separator) reads as a space; text never survives it.
      out += " ";
    } else out += char;
  }
  return out.replace(/ {2,}/g, " ");
}

const codePoints = (value: string) => [...value].length;

export function buildDocument(ir: IrResult, options: BuildOptions = {}): TextImportRead {
  const counts = new Map<ImportOmittedKindV2, number>();
  const omit = (kind: ImportOmittedKindV2) => counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const unresolved = new Set<string>();
  const usedSources = new Map<string, DocumentSource>();
  const nodes: DocumentNodeV4[] = [];
  let size = jsonBytes({ schemaVersion: 4, nodes: [], sources: [] });
  const charge = (bytes: number) => {
    size += bytes + 1;
    if (size > MAX_EVIDENCE_SEGMENT_BYTES) throw new OutputTooLarge();
  };

  const textNode = (text: string, flags: Omit<Extract<IrInline, { k: "text" }>, "k" | "text">) => {
    const marks: MarkV4[] = [];
    if (flags.bold === true) marks.push("bold");
    if (flags.italic === true) marks.push("italic");
    if (flags.underline === true) marks.push("underline");
    if (flags.sup === true) marks.push("sup");
    else if (flags.sub === true) marks.push("sub");
    if (flags.href !== undefined && flags.href.length <= MAX_LINK_LENGTH) {
      if (LINK_PATTERN.test(flags.href)) marks.push({ type: "link", href: flags.href });
    }
    marks.push("imported");
    return { type: "text", text, marks } satisfies TextNodeV4;
  };

  const sameMarks = (a: TextNodeV4, b: TextNodeV4) =>
    JSON.stringify(a.marks) === JSON.stringify(b.marks);

  /** Inline runs to v4 inline nodes. `atoms` is false in a heading, which takes no atom. */
  const inlineNodes = (runs: readonly IrInline[], atoms: boolean): InlineNodeV4[] => {
    const out: InlineNodeV4[] = [];
    const push = (node: InlineNodeV4) => {
      const last = out[out.length - 1];
      if (node.type === "text" && last?.type === "text" && sameMarks(last, node)) {
        out[out.length - 1] = { ...last, text: last.text + node.text };
      } else out.push(node);
    };
    const pushText = (text: string, flags: Parameters<typeof textNode>[1] = {}) => {
      const cleaned = cleanText(text);
      if (cleaned !== "") push(textNode(cleaned, flags));
    };
    for (const run of runs) {
      switch (run.k) {
        case "text":
          pushText(run.text, run);
          break;
        case "math": {
          const tex = cleanText(run.tex).trim();
          if (atoms && tex !== "" && isAllowedTrimmedText(tex, MAX_INLINE_FORMULA_CODE_POINTS)) {
            push({ type: "inlineFormula", tex });
          } else {
            // A heading takes no atom, and a long formula does not fit one: the TeX stays as text.
            omit("equation");
            pushText(tex);
          }
          break;
        }
        case "cite": {
          const source = options.sources?.get(run.key);
          const locator = run.locator === undefined ? undefined : cleanText(run.locator).trim();
          if (atoms && source !== undefined) {
            usedSources.set(source.id, source);
            const citation: InlineNodeV4 = { type: "citation", sourceId: source.id };
            if (locator !== undefined && isAllowedText(locator, 100)) {
              push({ ...citation, locator } as InlineNodeV4);
            } else push(citation);
          } else {
            if (source === undefined) unresolved.add(run.key);
            pushText(`[${run.key}]`);
          }
          break;
        }
        case "note": {
          const note = cleanText(run.text).trim();
          if (atoms && isAllowedTrimmedText(note, MAX_FOOTNOTE_TEXT_CODE_POINTS)) {
            push({ type: "footnote", text: note });
          } else omit("footnote");
          break;
        }
        case "image":
          omit("image");
          break;
      }
    }
    // A block never starts or ends with a space.
    const first = out[0];
    if (first?.type === "text") {
      const text = first.text.trimStart();
      if (text === "") out.shift();
      else out[0] = { ...first, text };
    }
    const last = out[out.length - 1];
    if (last?.type === "text") {
      const text = last.text.trimEnd();
      if (text === "") out.pop();
      else out[out.length - 1] = { ...last, text };
    }
    for (const node of out) if (node.type === "text") bounded(node.text);
    return out;
  };

  const emit = (node: DocumentNodeV4) => {
    const envelope =
      "children" in node ? jsonBytes({ ...node, children: [] }) : jsonBytes({ ...node, rows: [] });
    charge(envelope);
    if ("children" in node) for (const child of node.children) charge(jsonBytes(child));
    if (node.type === "table") for (const row of node.rows) charge(jsonBytes(row));
    nodes.push(node);
  };

  const paragraph = (inline: readonly IrInline[]) => {
    emit({ type: "paragraph", id: newNodeId(options.uuid), children: inlineNodes(inline, true) });
  };

  const tableBlock = (block: Extract<IrBlock, { k: "table" }>) => {
    const width = block.rows.reduce((most, row) => Math.max(most, row.length), 0);
    const rows = block.rows.map((row) => {
      const cells = row.map((cell) => cleanText(cell).trim());
      while (cells.length < width) cells.push("");
      return cells;
    });
    const title = block.title === undefined ? undefined : cleanText(block.title).trim();
    const fits =
      rows.length > 0 &&
      width > 0 &&
      rows.length * width <= MAX_TABLE_CELLS &&
      rows.every((row) => row.every((cell) => codePoints(cell) <= MAX_TABLE_CELL_CODE_POINTS));
    if (fits) {
      const node: DocumentNodeV4 = {
        type: "table",
        id: newNodeId(options.uuid),
        rows,
        header: block.header && rows.length > 1,
        stripes: false,
        landscape: false,
        ...(title !== undefined && isAllowedTrimmedText(title, MAX_FIGURE_TEXT_CODE_POINTS)
          ? { title }
          : {}),
      };
      const check = { schemaVersion: 4, nodes: [{ ...node, id: CHECK_ID }], sources: [] };
      if (validateDocumentV4(check).ok) {
        emit(node);
        return;
      }
    }
    // A table document v4 cannot hold is read as one paragraph per row, and counted.
    omit("table");
    for (const row of rows) {
      const text = row.filter((cell) => cell !== "").join(" | ");
      if (text !== "") paragraph([{ k: "text", text }]);
    }
  };

  const formulaBlock = (tex: string) => {
    const clean = cleanText(tex).trim();
    if (clean === "") return;
    if (isAllowedTrimmedText(clean, MAX_FORMULA_TEX_CODE_POINTS)) {
      emit({ type: "formula", id: newNodeId(options.uuid), tex: clean });
    } else {
      omit("equation");
      paragraph([{ k: "text", text: clean }]);
    }
  };

  const codeBlock = (block: Extract<IrBlock, { k: "code" }>) => {
    // Code keeps its line breaks and indentation; only forbidden code points go.
    let text = "";
    for (const char of nfcOf(block.text).replace(/\r\n?/g, "\n")) {
      text += char === "\n" || char === "\t" || isAllowedText(char, 1) ? char : " ";
    }
    text = text.replace(/\n+$/, "");
    if (text.trim() === "") return;
    const language = block.language?.toLowerCase();
    const named =
      language === undefined ? undefined : (CODE_LANGUAGE_ALIASES.get(language) ?? language);
    const known = CODE_LANGUAGES.find((candidate) => candidate === named);
    const node: DocumentNodeV4 = {
      type: "codeBlock",
      id: newNodeId(options.uuid),
      children: [{ type: "text", text, marks: ["imported"] }],
      ...(known === undefined ? {} : { language: known }),
    };
    if (
      validateDocumentV4({ schemaVersion: 4, nodes: [{ ...node, id: CHECK_ID }], sources: [] }).ok
    ) {
      emit(node);
    } else {
      // Not a valid code block (e.g. a character code blocks refuse): read as text lines.
      for (const line of text.split("\n")) {
        if (line.trim() !== "") paragraph([{ k: "text", text: line }]);
      }
    }
  };

  try {
    for (const block of ir.blocks) {
      switch (block.k) {
        case "heading": {
          const level = Math.min(Math.max(block.level, 1), MAX_HEADING_LEVEL) as 1 | 2 | 3;
          const children = inlineNodes(block.inline, false) as TextNodeV4[];
          if (children.length === 0) break;
          emit({ type: "heading", id: newNodeId(options.uuid), level, children });
          break;
        }
        case "para": {
          const children = inlineNodes(block.inline, true);
          if (children.length > 0) {
            emit({ type: "paragraph", id: newNodeId(options.uuid), children });
          }
          break;
        }
        case "item": {
          const children = inlineNodes(block.inline, true);
          if (children.length === 0) break;
          const level = Math.min(Math.max(block.level, 0), MAX_LIST_LEVEL) as 0 | 1 | 2;
          emit({
            type: block.ordered ? "orderedItem" : "bulletItem",
            id: newNodeId(options.uuid),
            children,
            ...(level === 0 ? {} : { level }),
          });
          break;
        }
        case "quote": {
          const children = inlineNodes(block.inline, true);
          if (children.length > 0) emit({ type: "quote", id: newNodeId(options.uuid), children });
          break;
        }
        case "code":
          codeBlock(block);
          break;
        case "formula":
          formulaBlock(block.tex);
          break;
        case "table":
          tableBlock(block);
          break;
        case "image": {
          // Nothing is fetched: the picture is not in the file, so only its place is kept.
          omit("image");
          const title = block.title === undefined ? undefined : cleanText(block.title).trim();
          emit({
            type: "image",
            id: newNodeId(options.uuid),
            widthPercent: 100,
            align: "center",
            landscape: false,
            ...(title !== undefined && isAllowedTrimmedText(title, MAX_FIGURE_TEXT_CODE_POINTS)
              ? { title }
              : {}),
          });
          break;
        }
      }
    }
    if (nodes.length === 0) {
      emit({ type: "paragraph", id: newNodeId(options.uuid), children: [] });
    }
  } catch (error) {
    if (!(error instanceof OutputTooLarge || error instanceof TextOutOfBounds)) throw error;
    return { ok: false, code: "CONTENT_TOO_LARGE" };
  }

  const sources = [...usedSources.values()];
  const checked = validateDocumentV4({ schemaVersion: 4, nodes, sources });
  if (!checked.ok) {
    // The builder only writes what v4 takes; a refusal here is a bug, read as a broken file (as DOCX).
    return { ok: false, code: "PACKAGE_INVALID" };
  }
  const contentCanonical = canonicalizeJcs(checked.doc);
  if (Buffer.byteLength(contentCanonical, "utf8") > MAX_EVIDENCE_SEGMENT_BYTES) {
    return { ok: false, code: "CONTENT_TOO_LARGE" };
  }
  return {
    ok: true,
    content: checked.doc,
    contentCanonical,
    omitted: IMPORT_OMITTED_KINDS_V2.filter((kind) => counts.has(kind)).map((omittedKind) => ({
      omittedKind,
      count: counts.get(omittedKind)!,
    })),
    ignored: ir.ignored,
    unresolvedCitations: [...unresolved].sort(),
  };
}

export type { SourceId };
