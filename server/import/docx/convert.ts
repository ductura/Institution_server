// The main part of a DOCX as a Ductura document v2 (SRV-1803, M8.2; ADR
// docs/adr/import-contract.md §2 and attack rows K6 to K8). Only the current
// text is taken: paragraphs, heading levels 1 to 3, list items, quotes, bold
// and italic. Tables are read cell by cell as paragraphs. Deleted text of a
// tracked change, field instructions (INCLUDETEXT, INCLUDEPICTURE, DDE ...),
// drawings, text boxes and alternate content are left out; a field keeps only
// its stored result and nothing is ever run (K7). A hyperlink keeps its text,
// its target never enters the content (K6), except a web or mail address as the link of document v5
// (V4Sink.linkTo). Author, date and rsid of a change
// or comment are never read into the content (K8); the traces only count
// insertions, deletions and comments. Text is NFC, without the FORBIDDEN code
// points of document v2, a control character becoming a space.
import {
  type BulletListStyle,
  canonicalMarks,
  type CitationNodeV5,
  type DocumentNodeV2,
  type HeadingLevel,
  type InlineNode,
  isForbiddenCodePoint,
  type ListLevelV5,
  type BlockLayout,
  markV5Type,
  type Mark,
  type MarkV5,
  MAX_PARAGRAPH_INDENT,
  type ParagraphAlignment,
  type ParagraphIndent,
  newNodeId,
  nfcOf,
  type OrderedListStyle,
} from "../../domain/index.ts";
import type { ImportTraceV1 } from "../../contracts/index.ts";

import type { CommentTracker } from "./comments.ts";
import type { Formatting, FormattingKind } from "./formatting.ts";
import {
  cancelsStyle,
  paragraphLookOf,
  type OwnStyles,
  type StylesStops,
} from "./paragraph-styles.ts";
import { runMarksOf } from "./run-marks.ts";
import { attributeOf, elementsOf, type XmlElement } from "./xml.ts";

export const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

export type BlockKind =
  | { kind: "paragraph" }
  /** `deep` is a level below the three a document has; `numbered` has a number or marker in Word. */
  | { kind: "heading"; level: HeadingLevel; deep?: true; numbered?: true }
  | { kind: "bulletItem" }
  | { kind: "quote"; numbered?: true };
/** A list item as its Word list shows it; only the reader of document v5 (numbering.ts) makes one. */
export type ListKind =
  | { kind: "bulletItem"; level: ListLevelV5; listStyle?: BulletListStyle }
  | { kind: "orderedItem"; level: ListLevelV5; listStyle?: OrderedListStyle; number: number };
export type TextRun = {
  text: string;
  marks: Mark[];
  underline?: boolean;
  /** Only with `V4Sink.formatting` and without `V4Sink.narrow`. */
  strike?: boolean;
  script?: "sup" | "sub";
  /** Small capitals, colour, letter spacing and marker (run-marks.ts); under the same two conditions. */
  look?: MarkV5[];
  /** The formatting it shows in Word, carried or not; only with `V4Sink.formatting`. */
  formatting?: readonly FormattingKind[];
};
/** A footnote reference in the text; only the v4 reader (convert-v4.ts) makes one. */
export type FootnoteRun = { footnote: string };
/**
 * A Word equation turned into LaTeX; only the v4 reader makes one. `display` is an equation
 * paragraph (`m:oMathPara`), otherwise it stands in the line.
 */
export type FormulaRun = { formula: string; display: boolean };
/** A citation of Zotero or Mendeley in place of its text; only with `V4Sink.cite`. */
export type CitationRun = { citation: CitationNodeV5 };
/** A line break inside the paragraph; only with `V4Sink.lines`. */
export type BreakRun = { lineBreak: true };
export type Run = TextRun | FootnoteRun | FormulaRun | CitationRun | BreakRun;
export type StyleInfo = {
  /** The kind its name gives, read once per style. */
  heading: number | undefined;
  quote: boolean;
  /** The built-in style of a caption, which Word names the same in every language. */
  caption: boolean;
  /** The style it is based on, linked once; one the file does not define counts by its id. */
  basedOn: StyleInfo | undefined;
  outline: number | undefined;
  list: boolean;
  numId: string | undefined;
  ilvl: string | undefined;
};

/** The tag of the content control Mendeley Cite puts around a citation; base64 follows. */
export const MENDELEY_TAG = "MENDELEY_CITATION_v3_";

export const isW = (element: XmlElement, local: string) =>
  element.ns === W_NS && element.local === local;
export const childW = (element: XmlElement, local: string) =>
  elementsOf(element).find((child) => isW(child, local));
export const valOf = (element: XmlElement | undefined) =>
  element === undefined ? undefined : attributeOf(element, W_NS, "val");

/** A w:b or w:i toggle: present without a value, or with a true value. */
export function toggle(element: XmlElement | undefined): boolean {
  if (element === undefined) return false;
  const value = valOf(element);
  return value === undefined || ["1", "true", "on"].includes(value.toLowerCase());
}

function outlineLevel(pPr: XmlElement | undefined): number | undefined {
  const value = valOf(pPr === undefined ? undefined : childW(pPr, "outlineLvl"));
  if (value === undefined || !/^[0-9]$/u.test(value)) return undefined;
  return Number(value);
}

/** The list a style names, read once: `list` as v2 reads it, `numId` and `ilvl` as written. */
function listOf(pPr: XmlElement | undefined): Pick<StyleInfo, "list" | "numId" | "ilvl"> {
  const numPr = pPr === undefined ? undefined : childW(pPr, "numPr");
  if (numPr === undefined) return { list: false, numId: undefined, ilvl: undefined };
  const numId = valOf(childW(numPr, "numId"));
  return { list: numId !== "0", numId, ilvl: valOf(childW(numPr, "ilvl")) };
}

const HEADING_NAME = /^(?:heading|naslov) ?([1-9])$/u;
const QUOTE_NAME = /^(?:quote|intense quote|citat|istaknuti citat)$/u;

/** What a style name alone says about its paragraphs. */
function kindOfName(rawName: string): Pick<StyleInfo, "heading" | "quote" | "caption"> {
  const name = rawName.toLowerCase();
  const heading = HEADING_NAME.exec(name);
  return {
    heading: heading === null ? undefined : Number(heading[1]) - 1,
    quote: QUOTE_NAME.test(name),
    caption: name === "caption",
  };
}

/** The one StyleInfo of an id. A style the file names but does not define has only its id. */
export function styleOf(styles: Map<string, StyleInfo>, id: string): StyleInfo {
  let style = styles.get(id);
  if (style === undefined) {
    style = { ...kindOfName(id), ...listOf(undefined), basedOn: undefined, outline: undefined };
    styles.set(id, style);
  }
  return style;
}

export function readStyles(styles: XmlElement | null): Map<string, StyleInfo> {
  const map = new Map<string, StyleInfo>();
  if (styles === null || !isW(styles, "styles")) return map;
  const parents = new Map<StyleInfo, string>();
  for (const style of elementsOf(styles)) {
    if (!isW(style, "style") || attributeOf(style, W_NS, "type") !== "paragraph") continue;
    const id = attributeOf(style, W_NS, "styleId");
    if (id === undefined) continue;
    const pPr = childW(style, "pPr");
    const info: StyleInfo = {
      ...kindOfName(valOf(childW(style, "name")) ?? ""),
      basedOn: undefined,
      outline: outlineLevel(pPr),
      ...listOf(pPr),
    };
    map.set(id, info);
    const parent = valOf(childW(style, "basedOn"));
    if (parent !== undefined) parents.set(info, parent);
  }
  // Linked after all are read: a style may be based on a later one.
  for (const [info, parent] of parents) info.basedOn = styleOf(map, parent);
  return map;
}

/** The kind of a paragraph style, along its basedOn chain (at most 20 steps, no cycle). */
function styleKind(
  styles: Map<string, StyleInfo>,
  styleId: string | undefined,
): Pick<StyleInfo, "outline" | "quote" | "list"> {
  const result: Pick<StyleInfo, "outline" | "quote" | "list"> = {
    outline: undefined,
    quote: false,
    list: false,
  };
  const seen = new Set<StyleInfo>();
  let style = styleId === undefined ? undefined : styleOf(styles, styleId);
  for (let step = 0; style !== undefined && step < 20 && !seen.has(style); step += 1) {
    seen.add(style);
    result.outline ??= style.heading ?? style.outline;
    if (style.quote) result.quote = true;
    if (style.list) result.list = true;
    style = style.basedOn;
  }
  return result;
}

/** Text as document v2 takes it: control characters become a space, FORBIDDEN code points go, NFC. */
export function cleanText(text: string, keepSoftHyphen = false, keepTab = false): string {
  let out = "";
  for (const char of text) {
    const codePoint = char.codePointAt(0)!;
    if (keepTab && char === "\t") out += char;
    else if (codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f)) out += " ";
    else if ((keepSoftHyphen && codePoint === 0x00ad) || !isForbiddenCodePoint(codePoint))
      out += char;
  }
  return nfcOf(out);
}

/**
 * What the v4 reader (convert-v4.ts) adds to the walk. Without it the walk is
 * the v2 reader, unchanged: nothing is counted and every hook is skipped.
 */
export type V4Sink = {
  /** Counts one thing the content leaves out (a field code, an endnote). */
  omit(kind: "endnote" | "field"): void;
  /** An element outside WordprocessingML, or a drawing, picture or object: counted by kind. */
  other(element: XmlElement, runs?: Run[]): void;
  /** A paragraph read, in place of the v2 block. */
  paragraph(kind: BlockKind | ListKind, runs: readonly Run[], layout?: ParagraphLayout): void;
  /** The list of a paragraph from the numbering part; without it every list item is a bullet. */
  readonly lists?: (
    paragraph: XmlElement,
    kind: BlockKind,
    styles: Context["styles"],
  ) => BlockKind | ListKind;
  /** Counts the formatting the content leaves out (formatting.ts); without it none is. */
  readonly formatting?: Formatting;
  /** The paragraphs of this sink keep `align` and `indent` (the body of document v5). */
  readonly layout?: boolean;
  /** The student's own styles of the file (paragraph-styles.ts); only with `layout`. */
  readonly ownStyles?: OwnStyles;
  /**
   * ED-POB-101-SRV, ED-POB-121-SRV: the text keeps its line breaks and tabs, the layout its tab
   * stops. Without it a break and a tab are a space, and are counted.
   */
  readonly lines?: boolean;
  /** A paragraph of the style of a horizontal rule, met before its `paragraph`; only with `lines`. */
  readonly rule?: () => void;
  /** A paragraph in the style of a caption, met before its `paragraph`; only with `lines`. */
  readonly caption?: () => void;
  /** ED-POB-35-SRV: the address of a link, for its text to carry; undefined leaves the text alone. */
  readonly linkTo?: (link: XmlElement) => string | undefined;
  /** For a published answer that has no `strike`, `sup`, `sub` or `look`: they are counted instead. */
  readonly narrow?: boolean;
  /** Set where the text is read for a footnote, which has no blocks. */
  readonly footnote?: boolean;
  /**
   * The citation of a field instruction or a content control tag whose text is `shown`, or null to
   * keep that text, which is then counted as a field left out (citations.ts).
   */
  readonly cite?: Cite;
  /** A table, in place of reading its cells as paragraphs. */
  table(table: XmlElement, context: Context): void;
};

type Cite = (code: string, shown: string) => CitationNodeV5 | null;

/** A place that takes no citation atom (a heading, a cell, a footnote): its text stays. */
export const KEEP_CITATION_TEXT: Cite = () => null;

/** An instruction longer than this is no citation (MAX_CITATION_CODE_LENGTH); the rest is dropped. */
const MAX_INSTRUCTION_LENGTH = 256 * 1024 + 1;

/** The outermost open field of a paragraph, followed until its end says whether it is a citation. */
type FollowedField = {
  readonly outer: OpenField | undefined;
  /** Where its text starts in the runs of the paragraph. */
  readonly from: number;
  code: string;
  /** A field inside its instruction: what the instruction says is not known. */
  nested: boolean;
};

/**
 * An open field, on top of those it stands in. `instruction` is true while it, or a field around
 * it, is in its instruction part (begin to separate).
 */
export type OpenField = { readonly instruction: boolean; readonly outer: OpenField | undefined };

export type Context = {
  readonly styles: Map<string, StyleInfo>;
  /** The innermost open field; a field itself never changes, so a walk can go back to one. */
  readonly fields: { open: OpenField | undefined };
  readonly traces: { insertion: number; deletion: number };
  readonly blocks: DocumentNodeV2[];
  readonly uuid: (() => string) | undefined;
  readonly v4?: V4Sink;
  /** Follows the comments of the file to their place (comments.ts); without it none is read. */
  readonly comments?: CommentTracker;
  /** How this paragraph reads citations; absent when they are not asked for. */
  cite?: Cite;
  followed?: FollowedField;
  /** The runs of the paragraph under the bookmark of our own heading number. */
  ownNumber?: { readonly id: string | undefined; readonly from: number; to?: number };
};

/** The style of an empty paragraph that is a horizontal rule, in our export and in LibreOffice. */
const RULE_STYLE = "HorizontalLine";

/** The bookmark of the export around the number it adds before a heading. */
const OWN_NUMBER = "_DucturaNum";

/**
 * Takes the number our export added out of a heading. What stands under the bookmark is only
 * dropped while it is still a number alone: words typed there in Word are the author's.
 */
function dropOwnNumber(context: Context, runs: Run[]): void {
  const own = context.ownNumber;
  if (own?.to === undefined) return;
  const text = runs
    .slice(own.from, own.to)
    .map((r) => ("text" in r ? r.text : "?"))
    .join("");
  if (/^\d+(\.\d+)* ?$/u.test(text)) runs.splice(own.from, own.to - own.from);
}

/** Puts the citation in place of the text from `from` on, or counts the field as left out. */
function settleField(context: Context, runs: Run[], from: number, code: string | null): void {
  const text = runs.slice(from);
  const shown = text
    .map((run) => ("text" in run ? run.text : "lineBreak" in run ? " " : ""))
    .join("");
  const citation =
    code !== null && shown.trim() !== "" && text.every((run) => "text" in run || "lineBreak" in run)
      ? (context.cite?.(code, shown) ?? null)
      : null;
  if (citation === null) context.v4?.omit("field");
  else runs.splice(from, text.length, { citation });
}

export function collectRuns(element: XmlElement, context: Context, runs: Run[]): void {
  for (const child of elementsOf(element)) {
    if (child.ns !== W_NS) {
      context.v4?.other(child, runs);
      continue;
    }
    switch (child.local) {
      case "r":
        readRun(child, context, runs);
        break;
      case "ins":
        context.traces.insertion += 1;
        collectRuns(child, context, runs);
        break;
      case "del":
        context.traces.deletion += 1;
        break;
      case "fldSimple": {
        if (context.cite === undefined) {
          context.v4?.omit("field");
          collectRuns(child, context, runs);
          break;
        }
        const from = runs.length;
        collectRuns(child, context, runs);
        settleField(context, runs, from, attributeOf(child, W_NS, "instr") ?? null);
        break;
      }
      case "bookmarkStart":
        if (attributeOf(child, W_NS, "name")?.startsWith(OWN_NUMBER) === true)
          context.ownNumber = { id: attributeOf(child, W_NS, "id"), from: runs.length };
        break;
      case "bookmarkEnd": {
        const own = context.ownNumber;
        if (own !== undefined && own.id === attributeOf(child, W_NS, "id")) own.to = runs.length;
        break;
      }
      case "hyperlink": {
        const before = runs.length;
        collectRuns(child, context, runs);
        const linked = runs.slice(before);
        const href = context.v4?.linkTo?.(child);
        if (href === undefined) context.v4?.formatting?.link(child, linked);
        else
          for (const run of linked)
            // A link inside a link keeps its own address: a text has one.
            if ("text" in run && !run.look?.some((mark) => markV5Type(mark) === "link"))
              run.look = [...(run.look ?? []), { type: "link", href }];
        break;
      }
      case "smartTag":
      case "customXml":
      case "moveTo":
      case "dir":
      case "bdo":
        collectRuns(child, context, runs);
        break;
      case "sdt": {
        const content = childW(child, "sdtContent");
        if (content === undefined) break;
        const from = runs.length;
        collectRuns(content, context, runs);
        if (context.cite === undefined) break;
        const sdtPr = childW(child, "sdtPr");
        const tag = valOf(sdtPr === undefined ? undefined : childW(sdtPr, "tag"));
        if (tag?.startsWith(MENDELEY_TAG) === true) settleField(context, runs, from, tag);
        break;
      }
      default:
        context.comments?.marker(child);
        break;
    }
  }
}

function readRun(run: XmlElement, context: Context, runs: Run[]): void {
  const rPr = childW(run, "rPr");
  const marks: Mark[] = [];
  let underline = false;
  let strike = false;
  let script: TextRun["script"];
  let look: MarkV5[] = [];
  if (rPr !== undefined) {
    if (context.v4 !== undefined) {
      const u = childW(rPr, "u");
      underline = u !== undefined && (valOf(u) ?? "single") === "single";
    }
    if (context.v4?.formatting !== undefined && context.v4.narrow !== true) {
      strike = toggle(childW(rPr, "strike"));
      const align = valOf(childW(rPr, "vertAlign"));
      script = align === "superscript" ? "sup" : align === "subscript" ? "sub" : undefined;
      look = runMarksOf(rPr);
      // The two underline marks never stand together.
      if (look.some((mark) => markV5Type(mark) === "underlineStyle")) underline = false;
    }
    if (toggle(childW(rPr, "b"))) marks.push("bold");
    if (toggle(childW(rPr, "i"))) marks.push("italic");
    // A run whose mark is a tracked insertion counts once, like w:ins.
    if (childW(rPr, "ins") !== undefined) context.traces.insertion += 1;
    if (childW(rPr, "del") !== undefined) context.traces.deletion += 1;
  }
  const lost = context.v4?.formatting;
  const formatting = lost?.run(rPr);
  const inInstruction = () => context.fields.open?.instruction === true;
  let text = "";
  const flush = () => {
    if (text === "") return;
    runs.push({
      text,
      marks: canonicalMarks(marks),
      ...(underline ? { underline } : {}),
      ...(strike ? { strike } : {}),
      ...(script === undefined ? {} : { script }),
      ...(look.length === 0 ? {} : { look }),
      ...(formatting === undefined ? {} : { formatting }),
    });
    text = "";
  };
  for (const child of elementsOf(run)) {
    if (child.ns !== W_NS) {
      context.v4?.other(child);
      continue;
    }
    switch (child.local) {
      case "fldChar": {
        const type = attributeOf(child, W_NS, "fldCharType");
        const { open } = context.fields;
        const { followed } = context;
        if (type === "begin") {
          context.fields.open = { instruction: true, outer: open };
          if (followed !== undefined && open?.instruction === true) followed.nested = true;
          if (context.cite === undefined || followed !== undefined || open?.instruction === true)
            context.v4?.omit("field");
          else {
            flush();
            context.followed = { outer: open, from: runs.length, code: "", nested: false };
          }
        } else if (type === "separate" && open !== undefined) {
          const { outer } = open;
          context.fields.open = { instruction: outer?.instruction === true, outer };
        } else if (type === "end") {
          context.fields.open = open?.outer;
          if (followed !== undefined && open !== undefined && open.outer === followed.outer) {
            flush();
            delete context.followed;
            const { code, nested, from } = followed;
            settleField(context, runs, from, nested || open.instruction ? null : code);
          }
        }
        break;
      }
      case "instrText": {
        const { followed } = context;
        if (followed !== undefined && context.fields.open?.outer === followed.outer) {
          const left = MAX_INSTRUCTION_LENGTH - followed.code.length;
          for (const part of child.children)
            if (typeof part === "string") followed.code += part.slice(0, left);
        }
        context.comments?.marker(child);
        break;
      }
      case "t":
        if (!inInstruction()) {
          const typed = child.children.filter((c): c is string => typeof c === "string").join("");
          lost?.typed(typed);
          // The number our own export put before a heading is not text of the work.
          if (context.ownNumber === undefined || context.ownNumber.to !== undefined)
            context.comments?.typed(typed);
          text += typed;
        }
        break;
      case "tab":
      case "br":
      case "cr": {
        if (inInstruction()) break;
        context.comments?.typed(" ");
        const lines = context.v4?.lines === true;
        const type = attributeOf(child, W_NS, "type");
        const turns = child.local !== "tab" && (type === "page" || type === "column");
        if (lines && child.local === "tab") text += "\t";
        else if (lines && !turns) {
          flush();
          runs.push({ lineBreak: true });
        } else {
          text += " ";
          lost?.lose(turns ? "pageBreak" : child.local === "tab" ? "tab" : "lineBreak");
        }
        break;
      }
      case "sym":
        // A character of a symbol font, named by its code there: it has no text to keep.
        if (!inInstruction()) lost?.lose("symbol");
        break;
      case "softHyphen":
        if (!inInstruction()) text += "­"; // U+00AD
        break;
      case "noBreakHyphen":
        if (!inInstruction()) {
          text += "‑"; // U+2011
          context.comments?.typed("‑");
        }
        break;
      case "footnoteReference": {
        const id = attributeOf(child, W_NS, "id");
        if (context.v4 === undefined || inInstruction() || id === undefined) break;
        flush();
        runs.push({ footnote: id });
        break;
      }
      case "endnoteReference":
        if (!inInstruction()) context.v4?.omit("endnote");
        break;
      case "drawing":
      case "pict":
      case "object":
        context.v4?.other(child);
        break;
      default:
        context.comments?.marker(child);
        break;
    }
  }
  flush();
}

/** The runs as text nodes: neighbours with the same marks are one node, joined once at its end. */
export function inlineOf(runs: readonly Run[]): InlineNode[] {
  const nodes: InlineNode[] = [];
  let group: { marks: Mark[]; parts: string[] } | undefined;
  const flush = () => {
    if (group === undefined) return;
    nodes.push({ type: "text", text: nfcOf(group.parts.join("")), marks: group.marks });
  };
  for (const run of runs) {
    if (!("text" in run)) continue;
    const text = cleanText(run.text);
    if (text === "") continue;
    if (group === undefined || group.marks.join() !== run.marks.join()) {
      flush();
      group = { marks: [...run.marks], parts: [] };
    }
    group.parts.push(text);
  }
  flush();
  return nodes;
}

export function blockKind(paragraph: XmlElement, styles: Map<string, StyleInfo>): BlockKind {
  const pPr = childW(paragraph, "pPr");
  const style = styleKind(styles, valOf(pPr === undefined ? undefined : childW(pPr, "pStyle")));
  const outline = outlineLevel(pPr) ?? style.outline;
  if (outline !== undefined && outline <= 8) {
    const level = Math.min(outline + 1, 3) as HeadingLevel;
    return { kind: "heading", level, ...(outline > 2 ? { deep: true } : {}) };
  }
  if (style.quote) return { kind: "quote" };
  if (listOf(pPr).list || style.list) return { kind: "bulletItem" };
  return { kind: "paragraph" };
}

export type ParagraphLayout = {
  readonly align?: ParagraphAlignment;
  readonly indent?: ParagraphIndent;
  /** The id of the paragraph's own style, and what it sets over it (v5 §2.24). */
  readonly style?: string;
  readonly layout?: BlockLayout;
};

const ALIGNMENTS: ReadonlyMap<string, ParagraphAlignment> = new Map([
  ["left", "left"],
  ["start", "left"],
  ["center", "center"],
  ["right", "right"],
  ["end", "right"],
  ["both", "justify"],
]);
/** One step of `indent`, as the export writes it (w:ind w:left). */
const INDENT_TWIPS = 360;

/**
 * What is set on the paragraph itself, as far as document v5 can say it: a style's is not taken,
 * so the look a file gets from its styles is not frozen into the text. An indent is taken only
 * when it is whole steps of the left side and nothing on the right.
 */
function layoutOf(pPr: XmlElement | undefined, stops: StylesStops): ParagraphLayout {
  if (pPr === undefined) return {};
  const align = ALIGNMENTS.get(valOf(childW(pPr, "jc")) ?? "");
  const ind = childW(pPr, "ind");
  const twips = (name: string) =>
    ind === undefined ? 0 : Number(attributeOf(ind, W_NS, name) ?? 0);
  const left = twips("left") || twips("start");
  const others = ["right", "end", "leftChars", "startChars", "rightChars", "endChars"].some(
    (name) => twips(name) !== 0,
  );
  const steps = left / INDENT_TWIPS;
  const indent =
    !others && Number.isInteger(steps) && steps >= 1 && steps <= MAX_PARAGRAPH_INDENT
      ? (steps as ParagraphIndent)
      : undefined;
  let { layout } = paragraphLookOf(pPr, stops);
  // A hanging first line without its indent would stand outside the margin.
  if (left !== 0 && indent === undefined && (layout?.firstLineIndent ?? 0) < 0)
    layout = without(layout, "firstLineIndent");
  return {
    ...(align === undefined ? {} : { align }),
    ...(indent === undefined ? {} : { indent }),
    ...(layout === undefined ? {} : { layout }),
  };
}

/** The layout without one key; undefined when nothing is left. */
function without(layout: BlockLayout | undefined, key: keyof BlockLayout): BlockLayout | undefined {
  const rest = Object.entries(layout ?? {}).filter(([name]) => name !== key);
  return rest.length === 0 ? undefined : (Object.fromEntries(rest) as BlockLayout);
}

/**
 * The layout of a heading, a list item or a quote, which have no indent of their own: a first line
 * set together with a left indent would be measured from a margin the block does not keep.
 */
function formatOf(pPr: XmlElement | undefined, stops: StylesStops): ParagraphLayout {
  let { layout } = paragraphLookOf(pPr, stops);
  const ind = pPr === undefined ? undefined : childW(pPr, "ind");
  const left =
    ind !== undefined &&
    ["left", "start"].some((name) => Number(attributeOf(ind, W_NS, name) ?? 0) !== 0);
  if (left) layout = without(layout, "firstLineIndent");
  return layout === undefined ? {} : { layout };
}

function readParagraph(paragraph: XmlElement, context: Context): void {
  const runs: Run[] = [];
  const kind = blockKind(paragraph, context.styles);
  const formatting = context.v4?.formatting;
  const pPr = formatting === undefined ? undefined : childW(paragraph, "pPr");
  const named = valOf(pPr === undefined ? undefined : childW(pPr, "pStyle"));
  // A heading, a list item and a quote have their look from the document's type, not from a style.
  const candidate =
    context.v4?.layout === true && kind.kind === "paragraph"
      ? context.v4.ownStyles?.of(named)
      : undefined;
  // A paragraph that takes away something of its style goes without it, and the loss is counted.
  const own = candidate && cancelsStyle(paragraph, candidate) ? undefined : candidate;
  formatting?.open(pPr, kind, context.v4?.footnote, own);
  delete context.ownNumber;
  const cite = context.v4?.cite;
  if (cite === undefined) delete context.cite;
  else context.cite = kind.kind === "heading" ? KEEP_CITATION_TEXT : cite;
  collectRuns(paragraph, context, runs);
  if (context.followed !== undefined) {
    // It ends in another paragraph, so it is no citation in the line.
    delete context.followed;
    context.v4?.omit("field");
  }
  context.comments?.typed(" ");
  if (kind.kind === "heading") dropOwnNumber(context, runs);
  if (context.v4 !== undefined) {
    const listed = context.v4.lists?.(paragraph, kind, context.styles) ?? kind;
    const stops = context.v4.lines === true ? (own?.layout?.tabStops ?? []) : undefined;
    if (named === RULE_STYLE && listed.kind === "paragraph" && runs.length === 0)
      context.v4.rule?.();
    if (
      named !== undefined &&
      listed.kind === "paragraph" &&
      styleOf(context.styles, named).caption
    )
      context.v4.caption?.();
    // Only a block of the body keeps its layout, and only a paragraph its alignment and indent.
    // Over a style every key the paragraph sets counts, also one that takes the style's away.
    const layout =
      context.v4.layout !== true
        ? undefined
        : listed.kind !== "paragraph"
          ? formatOf(pPr, stops)
          : own === undefined
            ? layoutOf(pPr, stops)
            : { style: own.id, ...paragraphLookOf(pPr, stops) };
    formatting?.paragraph(pPr, runs, layout);
    context.v4.paragraph(listed, runs, layout);
    return;
  }
  const children = inlineOf(runs);
  const id = newNodeId(context.uuid);
  // An empty paragraph says nothing to a reader: its comments go on to the next block with text.
  if (children.length > 0) context.comments?.placed(id);
  // An empty heading or list item says nothing; an empty paragraph keeps the spacing.
  if (children.length === 0 && kind.kind !== "paragraph") {
    context.blocks.push({ type: "paragraph", id, children });
    return;
  }
  if (kind.kind === "heading") {
    context.blocks.push({ type: "heading", id, level: kind.level, children });
  } else {
    context.blocks.push({ type: kind.kind, id, children });
  }
}

export function readBlocks(container: XmlElement, context: Context): void {
  for (const child of elementsOf(container)) {
    if (child.ns !== W_NS) {
      context.v4?.other(child);
      continue;
    }
    if (child.local === "p") readParagraph(child, context);
    else if (child.local === "tbl" && context.v4 !== undefined) context.v4.table(child, context);
    else if (child.local === "tbl" || child.local === "tr" || child.local === "tc")
      readBlocks(child, context);
    else if (child.local === "sdt") {
      const content = childW(child, "sdtContent");
      if (content !== undefined) readBlocks(content, context);
    } else if (child.local === "customXml") readBlocks(child, context);
    else if (child.local === "ins") {
      context.traces.insertion += 1;
      readBlocks(child, context);
    } else if (child.local === "del") context.traces.deletion += 1;
    else context.comments?.marker(child);
  }
}

export type Converted = {
  readonly nodes: DocumentNodeV2[];
  readonly traces: ImportTraceV1[];
};

type MainParts = { document: XmlElement; styles: XmlElement | null; comments: XmlElement | null };

/** The number of comments of the comments part, 0 without one. */
export function commentCount(comments: XmlElement | null): number {
  return comments !== null && isW(comments, "comments")
    ? elementsOf(comments).filter((c) => isW(c, "comment")).length
    : 0;
}

/**
 * Walks the body of the main part with the v2 rules, and the v4 sink when one
 * is given; null when the main part is not a WordprocessingML document
 * (Strict OOXML included). The traces are the same with and without a sink.
 */
export function walkDocument(
  parts: MainParts,
  uuid: (() => string) | undefined,
  v4?: V4Sink,
  comments?: CommentTracker,
): { context: Context; traces: ImportTraceV1[] } | null {
  const { document } = parts;
  if (!isW(document, "document")) return null;
  const body = childW(document, "body");
  if (body === undefined) return null;
  const context: Context = {
    styles: readStyles(parts.styles),
    fields: { open: undefined },
    traces: { insertion: 0, deletion: 0 },
    blocks: [],
    uuid,
    ...(v4 === undefined ? {} : { v4 }),
    ...(comments === undefined ? {} : { comments }),
  };
  readBlocks(body, context);
  const commented = commentCount(parts.comments);
  const counts: [ImportTraceV1["traceKind"], number][] = [
    ["comment", commented],
    ["deletion", context.traces.deletion],
    ["insertion", context.traces.insertion],
  ];
  return {
    context,
    traces: counts
      .filter(([, count]) => count > 0)
      .map(([traceKind, count]) => ({ traceKind, count })),
  };
}

/** null when the main part is not a WordprocessingML document (Strict OOXML included). */
export function convertDocument(
  parts: MainParts,
  uuid?: () => string,
  comments?: CommentTracker,
): Converted | null {
  const walked = walkDocument(parts, uuid, undefined, comments);
  if (walked === null) return null;
  const { context, traces } = walked;
  if (context.blocks.length === 0) {
    context.blocks.push({ type: "paragraph", id: newNodeId(uuid), children: [] });
  }
  return { nodes: context.blocks, traces };
}
