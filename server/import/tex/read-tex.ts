// Reads a received LaTeX file into a Ductura document v4 (UVOZ-TEX-MD-SRV).
// Parser: unified-latex (MIT), no Pandoc. It builds a syntax tree and nothing
// else: no macro is expanded or run, `\input`, `\include` and `\write18` are
// never followed, an `\includegraphics` path is never opened, and a URL stays
// text (K6 to K8). What the document cannot hold is counted: pictures,
// tables that do not fit and formulas that are too long by kind, every other
// command with no counterpart in `ignored`.
import { parse } from "@unified-latex/unified-latex-util-parse";
import { printRaw } from "@unified-latex/unified-latex-util-print-raw";

import type { ImportReadLimitsV1, ImportReadRejectCode } from "../../contracts/index.ts";
import {
  buildDocument,
  decodeTextFile,
  type BuildOptions,
  type IrBlock,
  type IrInline,
  type TextImportRead,
} from "../text/index.ts";

type LNode = {
  readonly type: string;
  readonly content?: string | readonly LNode[] | LNode;
  readonly env?: string | LNode;
  readonly args?: readonly LNode[];
  readonly openMark?: string;
};

export type TexRead = TextImportRead | { readonly ok: false; readonly code: ImportReadRejectCode };

/** Nesting of groups and environments read; deeper is refused, never flattened silently. */
const MAX_DEPTH = 60;

class TooDeep extends Error {}

const BOLD = new Set(["textbf", "bfseries", "bf", "mathbf"]);
const ITALIC = new Set(["textit", "emph", "textsl", "itshape", "it", "em", "slshape", "mathit"]);
const PLAIN_WRAPPERS = new Set([
  "texttt",
  "textsc",
  "textrm",
  "textsf",
  "textnormal",
  "mbox",
  "text",
  "hbox",
  "ttfamily",
  "textup",
  "textmd",
  "uppercase",
  "lowercase",
  "MakeUppercase",
  "MakeLowercase",
  "foreignlanguage",
]);
const CITE_MACROS = new Set([
  "cite",
  "citep",
  "citet",
  "citealp",
  "citealt",
  "citeauthor",
  "citeyear",
  "parencite",
  "textcite",
  "autocite",
  "footcite",
  "smartcite",
  "supercite",
]);
const ESCAPES = new Map<string, string>([
  ["%", "%"],
  ["&", "&"],
  ["_", "_"],
  ["#", "#"],
  ["$", "$"],
  ["{", "{"],
  ["}", "}"],
  ["textbackslash", "\\"],
  ["textasciitilde", "~"],
  ["textasciicircum", "^"],
  ["ldots", "…"],
  ["dots", "…"],
  ["textellipsis", "…"],
  ["textbullet", "•"],
  ["textendash", "–"],
  ["textemdash", "—"],
  ["textquoteleft", "‘"],
  ["textquoteright", "’"],
  ["S", "§"],
  ["P", "¶"],
  ["copyright", "©"],
  ["textregistered", "®"],
  ["texttrademark", "™"],
]);
const SPACES = new Set([
  "quad",
  "qquad",
  ",",
  ";",
  "!",
  " ",
  ":",
  "enspace",
  "thinspace",
  "\\",
  "newline",
  "linebreak",
  "hfill",
  "par",
  "noindent",
  "indent",
  "centering",
  "smallskip",
  "medskip",
  "bigskip",
]);
const DROPPED = new Set([
  "label",
  "index",
  "vspace",
  "hspace",
  "vfill",
  "pagebreak",
  "newpage",
  "clearpage",
  "cleardoublepage",
  "hline",
  "cline",
  "toprule",
  "midrule",
  "bottomrule",
  "endhead",
  "endfirsthead",
  "endfoot",
  "endlastfoot",
  "rowcolor",
  "cellcolor",
  "noalign",
  "nocite",
  "footnotemark",
  "footnotetext",
  "protect",
  "relax",
  "normalsize",
  "small",
  "large",
  "Large",
  "LARGE",
  "huge",
  "Huge",
  "tiny",
  "footnotesize",
  "scriptsize",
  "color",
  "pagestyle",
  "thispagestyle",
  "setlength",
  "setcounter",
  "addtocounter",
  "linespread",
  "raggedright",
  "raggedleft",
  "tableofcontents",
  "listoffigures",
  "listoftables",
  "maketitle",
  "appendix",
  "frontmatter",
  "mainmatter",
  "backmatter",
  "bibliographystyle",
  "bibliography",
  "printbibliography",
  "addbibresource",
  "graphicspath",
  "documentclass",
  "usepackage",
  "RequirePackage",
  "newcommand",
  "renewcommand",
  "providecommand",
  "newenvironment",
  "renewenvironment",
  "def",
  "let",
  "newtheorem",
  "title",
  "author",
  "date",
  "thanks",
  "input",
  "include",
  "includeonly",
  "write",
  "openout",
  "read",
  "usetikzlibrary",
]);
const SECTION_LEVEL = new Map<string, number>([
  ["part", 1],
  ["chapter", 1],
  ["section", 1],
  ["subsection", 2],
  ["subsubsection", 3],
  ["paragraph", 3],
  ["subparagraph", 3],
]);
const LIST_ENVS = new Set(["itemize", "enumerate", "description", "compactitem", "compactenum"]);
const QUOTE_ENVS = new Set(["quote", "quotation", "abstract", "verse"]);
const CODE_ENVS = new Set(["verbatim", "lstlisting", "minted", "Verbatim", "verbatim*", "alltt"]);
const ALIGN_ENVS = new Map<string, string>([
  ["align", "aligned"],
  ["align*", "aligned"],
  ["alignat", "aligned"],
  ["alignat*", "aligned"],
  ["flalign", "aligned"],
  ["flalign*", "aligned"],
  ["eqnarray", "aligned"],
  ["eqnarray*", "aligned"],
  ["gather", "gathered"],
  ["gather*", "gathered"],
  ["multline", "gathered"],
  ["multline*", "gathered"],
]);
const TABLE_ENVS = new Set(["tabular", "tabular*", "tabularx", "longtable", "array"]);
const FLOAT_ENVS = new Set([
  "table",
  "table*",
  "figure",
  "figure*",
  "wrapfigure",
  "wraptable",
  "sidewaystable",
  "sidewaysfigure",
]);
const SKIPPED_ENVS = new Set([
  "comment",
  "thebibliography",
  "filecontents",
  "filecontents*",
  "tikzpicture",
]);

type Flags = {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  sup?: boolean;
  sub?: boolean;
  href?: string;
};
type Ctx = { list?: { ordered: boolean; level: number }; quote?: boolean };

const isNode = (value: unknown): value is LNode =>
  typeof value === "object" && value !== null && "type" in value;
const nodesOf = (node: LNode): readonly LNode[] =>
  Array.isArray(node.content) ? (node.content as readonly LNode[]) : [];
const stringOf = (node: LNode): string => (typeof node.content === "string" ? node.content : "");
const envName = (node: LNode): string =>
  typeof node.env === "string" ? node.env : isNode(node.env) ? stringOf(node.env) : "";
const mandatory = (node: LNode): readonly LNode[] =>
  (node.args ?? []).filter((arg) => arg.openMark === "{");
const optional = (node: LNode): readonly LNode[] =>
  (node.args ?? []).filter((arg) => arg.openMark === "[" && nodesOf(arg).length > 0);
/** The last argument that holds something: what a sectioning command or `\item` is about. */
const lastArg = (node: LNode): readonly LNode[] => {
  const args = node.args ?? [];
  for (let i = args.length - 1; i >= 0; i -= 1) {
    if (nodesOf(args[i]!).length > 0) return nodesOf(args[i]!);
  }
  return [];
};

/** Typographic ligatures of TeX text: dashes and quotes, the only ones that matter in prose. */
function typeset(text: string): string {
  return text.replace(/---/g, "—").replace(/--/g, "–").replace(/``/g, "“").replace(/''/g, "”");
}

export function readTex(
  bytes: Uint8Array,
  limits: ImportReadLimitsV1,
  options: BuildOptions = {},
): TexRead {
  const decoded = decodeTextFile(bytes, limits);
  if (!decoded.ok) return decoded;
  let root: LNode;
  try {
    root = parse(decoded.text) as unknown as LNode;
  } catch {
    return { ok: false, code: "PACKAGE_INVALID" };
  }

  const blocks: IrBlock[] = [];
  let ignored = 0;
  // Only a real `\chapter` command shifts the levels, never the word in running text.
  const hasChapter = (nodes: readonly LNode[], depth = 0): boolean =>
    depth <= MAX_DEPTH &&
    nodes.some(
      (node) =>
        (node.type === "macro" && stringOf(node) === "chapter") ||
        hasChapter(nodesOf(node), depth + 1) ||
        (node.args ?? []).some((arg) => hasChapter(nodesOf(arg), depth + 1)),
    );
  const chapters = hasChapter(nodesOf(root));

  /** Inline runs of `nodes`. Block-level commands inside read as their text. */
  const inline = (nodes: readonly LNode[], start: Flags, depth: number): IrInline[] => {
    if (depth > MAX_DEPTH) throw new TooDeep();
    const out: IrInline[] = [];
    let flags: Flags = { ...start };
    let pending = "";
    const flush = () => {
      if (pending !== "") out.push({ k: "text", text: typeset(pending), ...flags });
      pending = "";
    };
    const sub = (inner: readonly LNode[], extra: Flags) => {
      flush();
      out.push(...inline(inner, { ...flags, ...extra }, depth + 1));
    };
    let swallow = false;
    for (const node of nodes) {
      // TeX drops the white space after a control word (`\\ldots and`).
      const skip = swallow && node.type === "whitespace";
      swallow = false;
      if (skip) continue;
      switch (node.type) {
        case "string":
          pending += stringOf(node) === "~" ? " " : stringOf(node);
          break;
        case "whitespace":
        case "parbreak":
          pending += " ";
          break;
        case "comment":
          break;
        case "group":
          sub(nodesOf(node), {});
          break;
        case "inlinemath":
        case "displaymath":
        case "mathenv":
          flush();
          out.push({ k: "math", tex: mathOf(node) });
          break;
        case "verb":
        case "verbatim":
          pending += stringOf(node);
          break;
        case "macro": {
          const name = stringOf(node);
          if (BOLD.has(name)) {
            if (mandatory(node).length > 0) sub(lastArg(node), { bold: true });
            else {
              flush();
              flags = { ...flags, bold: true };
            }
          } else if (ITALIC.has(name)) {
            if (mandatory(node).length > 0) sub(lastArg(node), { italic: true });
            else {
              flush();
              flags = { ...flags, italic: true };
            }
          } else if (name === "underline") sub(lastArg(node), { underline: true });
          else if (name === "textsuperscript") sub(lastArg(node), { sup: true });
          else if (name === "textsubscript") sub(lastArg(node), { sub: true });
          else if (PLAIN_WRAPPERS.has(name)) sub(lastArg(node), {});
          else if (name === "href") {
            const [url, text] = mandatory(node);
            flush();
            out.push(
              ...inline(
                text === undefined ? [] : nodesOf(text),
                {
                  ...flags,
                  ...(url === undefined ? {} : { href: printRaw(nodesOf(url) as never) }),
                },
                depth + 1,
              ),
            );
          } else if (name === "url") {
            const url = printRaw(lastArg(node) as never);
            flush();
            out.push({ k: "text", text: url, ...flags, href: url });
          } else if (CITE_MACROS.has(name)) {
            flush();
            const keys = printRaw(lastArg(node) as never)
              .split(",")
              .map((key: string) => key.trim());
            const notes = optional(node);
            const locator =
              notes.length === 0 ? undefined : plain(nodesOf(notes[notes.length - 1]!), depth + 1);
            keys
              .filter((key: string) => key !== "")
              .forEach((key: string, i: number) => {
                if (i > 0) out.push({ k: "text", text: " ", ...flags });
                out.push({
                  k: "cite",
                  key,
                  ...(locator === undefined || locator === "" ? {} : { locator }),
                });
              });
          } else if (name === "footnote") {
            flush();
            out.push({ k: "note", text: plain(lastArg(node), depth + 1) });
          } else if (name === "includegraphics") {
            flush();
            out.push({ k: "image" });
          } else if (name === "multicolumn" || name === "multirow") {
            const parts = mandatory(node);
            sub(parts.length === 0 ? [] : nodesOf(parts[parts.length - 1]!), {});
          } else if (ESCAPES.has(name)) {
            pending += ESCAPES.get(name)!;
            swallow = /^[A-Za-z]+$/.test(name);
          } else if (SPACES.has(name)) pending += " ";
          else if (
            DROPPED.has(name) ||
            name === "ref" ||
            name === "eqref" ||
            name === "pageref" ||
            name === "caption" ||
            name === "item"
          ) {
            if (name !== "label") ignored += 1;
          } else if (SECTION_LEVEL.has(name)) sub(lastArg(node), {});
          else if (node.args !== undefined && mandatory(node).length > 0) {
            // An unknown command with an argument: its text is kept, the command itself is not run.
            sub(lastArg(node), {});
          } else ignored += 1;
          break;
        }
        case "environment":
          // A nested environment inside running text keeps only its words.
          sub(nodesOf(node), {});
          break;
        default:
          break;
      }
    }
    flush();
    return out;
  };

  /** The words of `nodes` as one line, formulas as their TeX. */
  const plain = (nodes: readonly LNode[], depth: number): string =>
    inline(nodes, {}, depth)
      .map((run) =>
        run.k === "text"
          ? run.text
          : run.k === "math"
            ? run.tex
            : run.k === "cite"
              ? `[${run.key}]`
              : "",
      )
      .join("")
      .replace(/\s+/g, " ")
      .trim();

  const mathOf = (node: LNode): string => {
    const name = node.type === "mathenv" ? envName(node) : "";
    const raw = printRaw(nodesOf(node) as never)
      .replace(/\\(?:label|tag)\s*\{[^}]*\}/g, " ")
      .replace(/\\(?:nonumber|notag)\b/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const wrapper = ALIGN_ENVS.get(name);
    return wrapper === undefined ? raw : `\\begin{${wrapper}} ${raw} \\end{${wrapper}}`;
  };

  const tableOf = (node: LNode, depth: number): IrBlock => {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell: LNode[] = [];
    const endCell = () => {
      row.push(plain(cell, depth + 1));
      cell = [];
    };
    const endRow = () => {
      endCell();
      if (row.some((text) => text !== "") || row.length > 1) rows.push(row);
      row = [];
    };
    for (const part of nodesOf(node)) {
      if (part.type === "string" && stringOf(part) === "&") endCell();
      else if (part.type === "macro" && stringOf(part) === "\\") endRow();
      else cell.push(part);
    }
    endRow();
    return { k: "table", rows, header: rows.length > 1 };
  };

  const codeOf = (node: LNode): IrBlock => {
    const text =
      typeof node.content === "string"
        ? node.content
        : nodesOf(node)
            .map((part) => (part.type === "string" ? stringOf(part) : printRaw(part as never)))
            .join("");
    const first = (node.args ?? []).map((arg) => printRaw(nodesOf(arg) as never));
    const language =
      envName(node) === "minted"
        ? first.find((arg) => arg !== "")
        : first
            .map((arg) => /language\s*=\s*([A-Za-z0-9+#-]+)/.exec(arg)?.[1])
            .find((l) => l !== undefined);
    return { k: "code", text, ...(language === undefined ? {} : { language }) };
  };

  const walk = (nodes: readonly LNode[], ctx: Ctx, depth: number, caption?: { text?: string }) => {
    if (depth > MAX_DEPTH) throw new TooDeep();
    let buf: LNode[] = [];
    const flush = () => {
      const runs = inline(buf, {}, depth + 1);
      buf = [];
      if (runs.every((run) => run.k === "text" && run.text.trim() === "")) return;
      if (ctx.list !== undefined) {
        blocks.push({ k: "item", ordered: ctx.list.ordered, level: ctx.list.level, inline: runs });
      } else if (ctx.quote === true) blocks.push({ k: "quote", inline: runs });
      else blocks.push({ k: "para", inline: runs });
    };
    for (const node of nodes) {
      const name = node.type === "macro" ? stringOf(node) : "";
      if (node.type === "parbreak") flush();
      else if (node.type === "macro" && SECTION_LEVEL.has(name)) {
        flush();
        const base = SECTION_LEVEL.get(name)!;
        const level =
          chapters && name !== "part" && name !== "chapter" ? Math.min(base + 1, 3) : base;
        blocks.push({ k: "heading", level, inline: inline(lastArg(node), {}, depth + 1) });
      } else if (node.type === "macro" && name === "item") {
        flush();
        const label = optional(node)[0];
        if (label !== undefined)
          buf.push(
            {
              type: "macro",
              content: "textbf",
              args: [{ type: "argument", openMark: "{", content: nodesOf(label) as never }],
            } as LNode,
            { type: "whitespace" },
          );
        walk(lastArg(node), ctx, depth + 1);
      } else if (node.type === "macro" && name === "includegraphics") {
        flush();
        blocks.push({
          k: "image",
          ...(caption?.text === undefined ? {} : { title: caption.text }),
        });
        if (caption !== undefined) delete caption.text;
      } else if (node.type === "macro" && name === "caption") {
        // Consumed by the float around it, or text of its own when there is none.
        if (caption !== undefined) caption.text = plain(lastArg(node), depth + 1);
        else ignored += 1;
      } else if (node.type === "displaymath" || node.type === "mathenv") {
        flush();
        blocks.push({ k: "formula", tex: mathOf(node) });
      } else if (node.type === "verbatim") {
        flush();
        blocks.push(codeOf(node));
      } else if (node.type === "environment") {
        const env = envName(node);
        flush();
        if (SKIPPED_ENVS.has(env)) ignored += 1;
        else if (CODE_ENVS.has(env)) blocks.push(codeOf(node));
        else if (LIST_ENVS.has(env)) {
          const level = ctx.list === undefined ? 0 : ctx.list.level + 1;
          walk(
            nodesOf(node),
            { ...ctx, list: { ordered: env === "enumerate" || env === "compactenum", level } },
            depth + 1,
          );
        } else if (QUOTE_ENVS.has(env)) walk(nodesOf(node), { ...ctx, quote: true }, depth + 1);
        else if (TABLE_ENVS.has(env)) {
          const table = tableOf(node, depth);
          blocks.push(
            table.k === "table" && caption?.text !== undefined
              ? { ...table, title: caption.text }
              : table,
          );
          if (caption !== undefined) delete caption.text;
        } else if (FLOAT_ENVS.has(env)) {
          const own: { text?: string } = {};
          // The caption may come after the content, so it is read first.
          const found = nodesOf(node).find(
            (part) => part.type === "macro" && stringOf(part) === "caption",
          );
          if (found !== undefined) own.text = plain(lastArg(found), depth + 1);
          walk(nodesOf(node), ctx, depth + 1, own);
        } else walk(nodesOf(node), ctx, depth + 1, caption);
      } else buf.push(node);
    }
    flush();
  };

  try {
    const top = nodesOf(root);
    const body = top.find((node) => node.type === "environment" && envName(node) === "document");
    walk(body === undefined ? top : nodesOf(body), {}, 0);
  } catch (error) {
    if (error instanceof TooDeep) return { ok: false, code: "CONTENT_TOO_LARGE" };
    throw error;
  }
  return buildDocument({ blocks, ignored }, options);
}
