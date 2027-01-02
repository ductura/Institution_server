// The main part of a DOCX as a Ductura document v4 (UVOZ-DOCX-FUSNOTE-SRV;
// Daniel's decision of 30. 11. 2026; ADR docs/adr/import-manifest-v2.md §5).
// The walk and every rule of the v2 reader (convert.ts) hold: the same text,
// the same traces, nothing run or fetched (K6 to K8). On top of it:
// - a footnote reference becomes a footnote atom of document v4 with the
//   plain text of that footnote (footnotes part, paragraphs joined by a
//   space); in a heading or a table cell, or when empty or longer than the
//   contract allows, it is left out and counted;
// - a table becomes a v4 table (cells as plain text, gridSpan and vMerge as
//   merges, a repeated first row as the header); a table v4 cannot hold is
//   read as paragraphs, as v2 does, and counted;
// - every text of the content carries the mark `imported` (contract v4 §3.1);
// - a Word equation (OMML) becomes LaTeX (omml-to-tex.ts): an inline formula atom, or a
//   formula block for an equation paragraph; in a heading, a table cell or a footnote, or
//   when too long for the node, its LaTeX stays as text and the equation is counted;
// - what the content leaves out is counted by kind (comments, endnotes,
//   equations, field codes, footnotes, headers and footers, images, tables,
//   text boxes). Only kinds and numbers, never text, author or date.
// With `lists` (ED-POB-120-SRV) the numbering part is read too and list items carry the level,
// marker and start number of document v5 (numbering.ts); without it nothing here changes.
// With them the formatting neither this content nor the import carries is counted (formatting.ts).
// With them the comments are read as points for the student too, beside the content (comments.ts).
// With `sourceId` (ED-POB-34-SRV) a Zotero or Mendeley citation in the text of the body becomes a
// citation atom and its records the sources (citations.ts); elsewhere, or when it cannot be read
// whole, its text stays and the field is counted.
// With `lines` (ED-POB-101-SRV, ED-POB-121-SRV) the text keeps its line breaks and tabs, the layout
// its tab stops, a horizontal rule is a block, and the caption beside a picture or a table is its
// title (captions.ts). A link to a web or mail address is the link of its text; the address is never
// opened, and any other target is left out and counted.
// With `basic` the content keeps to the blocks and marks the two document v4 routes publish: the
// underline is not marked, and an equation stays as LaTeX text and is counted.
import { createHash } from "node:crypto";

import {
  type DocumentNodeV4,
  type DocumentNodeV5,
  type DocumentSourceV5,
  type HorizontalRuleNode,
  type ImageNode,
  type InlineNodeV5,
  isAllowedText,
  isAllowedTrimmedText,
  isLinkHref,
  type MarkV4,
  type MarkV5,
  MARK_V5_ORDER,
  marksV4Key,
  markV5Type,
  MAX_EVIDENCE_SEGMENT_BYTES,
  MAX_FOOTNOTE_TEXT_CODE_POINTS,
  MAX_FORMULA_TEX_CODE_POINTS,
  MAX_INLINE_FORMULA_TEX_CODE_POINTS,
  MAX_TABLE_CELL_CODE_POINTS,
  MAX_TABLE_CELLS,
  newNodeId,
  nfcOf,
  type TableMerge,
  type TableNode,
  type TextNodeV4,
  TextOutOfBounds,
  validateDocumentV4,
  type ParagraphStyle,
} from "../../domain/index.ts";
import {
  IMPORT_OMITTED_KINDS_V2,
  type ImportOmittedKindV2,
  type ImportOmittedV2,
  type ImportTraceV1,
} from "../../contracts/index.ts";

import { createCitationReader } from "./citations.ts";
import { withCaptions } from "./captions.ts";
import { commentsOf, NO_COMMENTS, type ImportComments } from "./comments.ts";
import {
  childW,
  cleanText,
  commentCount,
  isW,
  KEEP_CITATION_TEXT,
  readBlocks,
  readStyles,
  valOf,
  W_NS,
  walkDocument,
  type BlockKind,
  type Context,
  type ListKind,
  type Run,
  type ParagraphLayout,
  type TextRun,
  type V4Sink,
} from "./convert.ts";
import {
  createFormatting,
  type Formatting,
  type FormattingOmitted,
  type Place,
} from "./formatting.ts";
import { createListRun, createLists } from "./numbering.ts";
import { createOwnStyles } from "./paragraph-styles.ts";
import { MATH_NS, ommlToTex } from "./omml-to-tex.ts";
import { IMPORT_IMAGE_MAX_BYTES, type DocxParts, type DocxImagePart } from "./package.ts";
import { attributeOf, elementsOf, type XmlElement } from "./xml.ts";

const MC_NS = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const VML_NS = "urn:schemas-microsoft-com:vml";
const OFFICE_NS = "urn:schemas-microsoft-com:office:office";
const WPS_NS = "http://schemas.microsoft.com/office/word/2010/wordprocessingShape";
const A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main";
const WP_NS = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
export { IMPORT_IMAGE_MAX_BYTES };
/** At most this many different pictures, and this many bytes of them, are taken from one DOCX. */
export const IMPORT_IMAGE_MAX_COUNT = 50;
export const IMPORT_IMAGE_MAX_TOTAL_BYTES = 20 * 1024 * 1024;
/**
 * At most this many picture references are looked at in one DOCX; later ones are left out unread.
 * A small file can name the same picture tens of thousands of times.
 */
export const IMPORT_IMAGE_MAX_REFERENCES = 4 * IMPORT_IMAGE_MAX_COUNT;
/** The text width Word gives a page by default (6 in), in EMU: 100% of the width of an image. */
const FULL_WIDTH_EMU = 6 * 914_400;
/** A valid id that only stands in while a table is checked; never in the content. */
const CHECK_ID = "00000000-0000-4000-8000-000000000000";
/** Footnotes Word keeps for its own layout, never referenced from the text. */
const LAYOUT_FOOTNOTES = new Set(["separator", "continuationSeparator", "continuationNotice"]);
/** Children of a table, or of its rows, that only the v2 walk reads correctly. */
const TABLE_LEVEL_BLOCKS = new Set(["p", "tbl", "tc", "sdt", "customXml", "ins", "del"]);
const ROW_LEVEL_BLOCKS = new Set(["p", "tbl", "tr", "sdt", "customXml", "ins", "del"]);

export type ConvertedV4 = {
  /** Nodes of document v4; with `lists` of document v5. */
  readonly nodes: DocumentNodeV5[];
  /** The records the citations name; empty without `sourceId`. */
  readonly sources: DocumentSourceV5[];
  readonly traces: ImportTraceV1[];
  readonly omitted: ImportOmittedV2[];
  /** The student's own styles (v5 §2.24); read only for the full answer with lists, else empty. */
  readonly paragraphStyles: ParagraphStyle[];
  /** The formatting left out here and by the import, by kind; only counted with `lists`, else empty. */
  readonly formattingOmitted: FormattingOmitted[];
  /** The comments of the file as points for the student; only read with `lists`, else empty. */
  readonly comments: ImportComments;
};

type Omit = (kind: ImportOmittedKindV2) => void;
type Charge = (bytes: number) => void;

class OutputTooLarge extends Error {}

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

function contains(element: XmlElement, test: (e: XmlElement) => boolean): boolean {
  return elementsOf(element).some((child) => test(child) || contains(child, test));
}

const isTextBox = (e: XmlElement) =>
  (e.ns === W_NS && e.local === "txbxContent") ||
  (e.ns === WPS_NS && e.local === "txbx") ||
  (e.ns === VML_NS && e.local === "textbox");
const isGraphic = (e: XmlElement) =>
  e.ns === W_NS && (e.local === "drawing" || e.local === "pict" || e.local === "object");
const isEquation = (e: XmlElement) =>
  e.ns === MATH_NS && (e.local === "oMath" || e.local === "oMathPara");
/** The line Word draws for three hyphens: a rectangle of VML that says it is a rule. */
const isRule = (e: XmlElement) =>
  e.ns === VML_NS &&
  e.local === "rect" &&
  ["t", "true", "1"].includes(attributeOf(e, OFFICE_NS, "hr") ?? "");
const isAlternate = (e: XmlElement) => e.ns === MC_NS && e.local === "AlternateContent";

function alternateBranch(element: XmlElement): XmlElement | undefined {
  return elementsOf(element).find(
    (child) =>
      child.ns === MC_NS &&
      (child.local === "Choice" || child.local === "Fallback") &&
      contains(child, (descendant) => isEquation(descendant) || isGraphic(descendant)),
  );
}

/** A picture of the DOCX that may become an attachment of the work (UVOZ-SLIKA). */
export type ExtractedImage = {
  readonly sha256: string;
  readonly mediaType: DocxImagePart["mediaType"];
  readonly bytes: Uint8Array;
};

/** The stored attachment of a picture: the hash is of the stored bytes, which carry no metadata. */
export type ImageAttachment = { readonly attachmentId: string; readonly attachmentSha256: string };

/**
 * Pictures of the main part. `found` is filled by the walk (distinct pictures
 * within the bounds). `attached` maps the SHA-256 of a picture to the id of the
 * attachment the caller stored for it (the original is hashed here, the stored copy has no metadata): with it an image block is built, without
 * it (the first pass) every picture is still counted as left out.
 */
export type ImageSink = {
  readonly found: ExtractedImage[];
  readonly attached?: ReadonlyMap<string, ImageAttachment>;
};

type Picture = { readonly embed: string; readonly width: number };

/** The one DrawingML picture inside a graphic, or null (chart, group, linked or no picture). */
function pictureOf(graphic: XmlElement): Picture | null {
  const blips: XmlElement[] = [];
  let extent: XmlElement | undefined;
  const visit = (element: XmlElement): void => {
    for (const child of elementsOf(element)) {
      if (child.ns === A_NS && child.local === "blip") blips.push(child);
      else if (child.ns === WP_NS && child.local === "extent" && extent === undefined)
        extent = child;
      visit(child);
    }
  };
  visit(graphic);
  const blip = blips[0];
  if (blips.length !== 1 || blip === undefined) return null;
  const embed = attributeOf(blip, R_NS, "embed");
  if (embed === undefined || embed === "" || attributeOf(blip, R_NS, "link") !== undefined)
    return null;
  // The alt text of the DOCX (wp:docPr descr) is not carried: document v4 has no alt field, and
  // `title` is the visible caption of the figure; Word often writes its own generated description.
  const cx = extent === undefined ? NaN : Number(attributeOf(extent, "", "cx"));
  const width = Number.isFinite(cx) && cx > 0 ? Math.round((cx / FULL_WIDTH_EMU) * 100) : 100;
  return { embed, width: Math.min(100, Math.max(20, width)) };
}

/** Picture references looked at so far and the SHA-256 of each picture part, for one walk. */
type PictureHashes = { references: number; readonly byPart: WeakMap<object, string> };

/** Takes the picture of a graphic: the node to build, or null when it stays left out. */
function takePicture(
  graphic: XmlElement,
  parts: DocxParts,
  sink: ImageSink,
  uuid: (() => string) | undefined,
  hashes: PictureHashes,
): ImageNode | null {
  if (++hashes.references > IMPORT_IMAGE_MAX_REFERENCES) return null;
  const picture = pictureOf(graphic);
  if (picture === null) return null;
  const part = parts.image(picture.embed);
  if (part === null || part.bytes.length > IMPORT_IMAGE_MAX_BYTES) return null;
  // Each picture part is hashed once, however often the text names it.
  let sha256 = hashes.byPart.get(part);
  if (sha256 === undefined) {
    sha256 = createHash("sha256").update(part.bytes).digest("hex");
    hashes.byPart.set(part, sha256);
  }
  if (!sink.found.some((image) => image.sha256 === sha256)) {
    const total = sink.found.reduce((sum, image) => sum + image.bytes.length, 0);
    if (
      sink.found.length >= IMPORT_IMAGE_MAX_COUNT ||
      total + part.bytes.length > IMPORT_IMAGE_MAX_TOTAL_BYTES
    ) {
      return null;
    }
    sink.found.push({ sha256, mediaType: part.mediaType, bytes: part.bytes });
  }
  const stored = sink.attached?.get(sha256);
  if (stored === undefined) return null;
  return {
    type: "image",
    id: newNodeId(uuid),
    attachmentId: stored.attachmentId,
    attachmentSha256: stored.attachmentSha256,
    widthPercent: picture.width,
    align: "center",
    landscape: false,
  };
}

/** Counts one representation of alternate content and one graphic per wrapper. */
function countOther(
  element: XmlElement,
  omit: Omit,
  take?: (graphic: XmlElement) => boolean,
  equation?: (equation: XmlElement) => void,
): void {
  /** A graphic is a text box, a picture taken as an image block, or an image left out. */
  const graphic = (part: XmlElement): void => {
    if (contains(part, isTextBox)) omit("textBox");
    else if (take === undefined || !take(part)) omit("image");
  };
  const keep = (part: XmlElement): void =>
    equation === undefined ? omit("equation") : equation(part);
  if (isEquation(element)) {
    keep(element);
    return;
  }
  if (isAlternate(element)) {
    const visit = (part: XmlElement): void => {
      if (isAlternate(part)) {
        const branch = alternateBranch(part);
        if (branch !== undefined) visit(branch);
      } else if (isEquation(part)) keep(part);
      else if (isGraphic(part)) graphic(part);
      else elementsOf(part).forEach(visit);
    };
    visit(element);
    return;
  }
  if (!isGraphic(element)) return;
  graphic(element);
}

const COMMAND_END = /\\[A-Za-z]+$/u;
/** `text` after LaTeX kept as text: a space where its first letter would run into a command. */
const afterTex = (tex: string, text: string) =>
  COMMAND_END.test(tex) && /^\p{L}/u.test(text) ? ` ${text}` : text;

/** The text runs joined, without footnote references (each counted as left out). */
function plainText(runs: readonly Run[], omit: Omit): string {
  let text = "";
  /** The LaTeX the text ends with, if it does. */
  let tex = "";
  for (const run of runs) {
    if ("text" in run) {
      const next = cleanText(run.text);
      if (next === "") continue;
      text += afterTex(tex, next);
      tex = "";
    } else if ("formula" in run) {
      // A table cell or footnote holds text only: the LaTeX stays there, and is counted.
      omit("equation");
      const next = cleanText(run.formula);
      if (next === "") continue;
      text += afterTex(tex, next);
      tex = next;
    } else if ("lineBreak" in run) text += " ";
    else omit("footnote");
  }
  return text;
}

/**
 * The equations of one `m:oMath` or `m:oMathPara` as formula runs, in order. An equation that
 * is empty or too large for the converter is counted as left out (never silently dropped).
 */
function takeEquation(element: XmlElement, runs: Run[], omit: Omit): void {
  const display = element.local === "oMathPara";
  const maths = display
    ? elementsOf(element).filter((e) => e.ns === MATH_NS && e.local === "oMath")
    : [element];
  if (maths.length === 0) omit("equation");
  for (const math of maths) {
    const tex = ommlToTex(math);
    if (tex === null) omit("equation");
    else runs.push({ formula: tex, display });
  }
}

type Reader = {
  readonly omit: Omit;
  readonly uuid: (() => string) | undefined;
  readonly footnote: (id: string) => string | null;
  readonly charge: Charge;
  /** Only bold, italic and imported marks, and no formula nodes. */
  readonly basic: boolean;
  /** The text keeps its tabs (V4Sink.lines). */
  readonly lines: boolean;
};

function inlineNodes(runs: readonly Run[], reader: Reader, atoms: boolean): InlineNodeV5[] {
  const nodes: InlineNodeV5[] = [];
  let group: { marks: MarkV5[]; parts: string[] } | undefined;
  /** The LaTeX the last text ends with, if it does. */
  let lastTex = "";
  const emit = (node: InlineNodeV5) => {
    reader.charge(jsonBytes(node) + (nodes.length === 0 ? 0 : 1));
    nodes.push(node);
  };
  const flush = () => {
    if (group === undefined) return;
    // `strike` is read only for v5, whose marks these then are.
    const marks = group.marks as MarkV4[];
    emit({ type: "text", text: nfcOf(group.parts.join("")), marks });
    group = undefined;
  };
  for (const item of runs) {
    let run: TextRun;
    let ownTex = "";
    if ("formula" in item) {
      const tex = cleanText(item.formula).trim();
      if (
        atoms &&
        !reader.basic &&
        tex !== "" &&
        isAllowedTrimmedText(tex, MAX_INLINE_FORMULA_TEX_CODE_POINTS)
      ) {
        flush();
        lastTex = "";
        emit({ type: "inlineFormula", tex });
        continue;
      }
      // A heading takes no atom and a long formula does not fit one: the LaTeX stays as text.
      reader.omit("equation");
      if (tex === "") continue;
      run = { text: tex, marks: [] };
      ownTex = tex;
    } else if ("citation" in item) {
      flush();
      lastTex = "";
      emit(item.citation);
      continue;
    } else if ("lineBreak" in item) {
      flush();
      lastTex = "";
      emit({ type: "hardBreak" });
      continue;
    } else if (!("text" in item)) {
      const text = atoms ? reader.footnote(item.footnote) : null;
      if (text === null) reader.omit("footnote");
      else {
        flush();
        lastTex = "";
        emit({ type: "footnote", text });
      }
      continue;
    } else run = item;
    // Only inline text allows discretionary hyphens. Cells, footnotes and formulas stay strict.
    const clean = cleanText(run.text, true, reader.lines);
    if (clean === "") continue;
    const text = afterTex(lastTex, clean);
    lastTex = ownTex;
    // `strike`, `sup`, `sub` and the look are read only for document v5 (convert.ts).
    const marks: MarkV5[] = [...run.marks];
    if (run.underline && !reader.basic) marks.push("underline");
    if (run.strike) marks.push("strike");
    if (run.script) marks.push(run.script);
    marks.push(...(run.look ?? []), "imported");
    marks.sort(
      (a, b) => MARK_V5_ORDER.indexOf(markV5Type(a)) - MARK_V5_ORDER.indexOf(markV5Type(b)),
    );
    if (group === undefined || marksV4Key(group.marks) !== marksV4Key(marks)) {
      flush();
      group = { marks, parts: [] };
    }
    group.parts.push(text);
  }
  flush();
  return nodes;
}

type Kind = BlockKind | ListKind;

/** Whether the block says something: line breaks alone do not. */
const says = (children: readonly InlineNodeV5[]) =>
  children.some((child) => child.type !== "hardBreak");

function paragraphNode(
  kind: Kind,
  runs: readonly Run[],
  reader: Reader,
  layout: ParagraphLayout = {},
): DocumentNodeV5 {
  const heading = kind.kind === "heading";
  const children = inlineNodes(runs, reader, !heading);
  const id = newNodeId(reader.uuid);
  const formatted = layout.layout === undefined ? {} : { layout: layout.layout };
  // As in v2: an empty heading or list item says nothing; an empty paragraph keeps the spacing.
  if (!says(children) || kind.kind === "paragraph") {
    return {
      type: "paragraph" as const,
      id,
      children,
      ...layout,
    };
  }
  if (kind.kind === "heading") {
    return {
      type: "heading" as const,
      id,
      level: kind.level,
      children: children as TextNodeV4[],
      ...formatted,
    };
  }
  if (!("level" in kind)) return { type: kind.kind, id, children, ...formatted };
  const shown = {
    id,
    children,
    ...formatted,
    ...(kind.level === 0 ? {} : { level: kind.level }),
  };
  // Two branches, so each item type keeps only the styles of its own.
  return kind.kind === "bulletItem"
    ? { type: kind.kind, ...shown, ...(kind.listStyle ? { listStyle: kind.listStyle } : {}) }
    : { type: kind.kind, ...shown, ...(kind.listStyle ? { listStyle: kind.listStyle } : {}) };
}

/** The layout of a block that goes on after an equation: it starts no new page of its own. */
const goingOn = (layout?: ParagraphLayout): ParagraphLayout | undefined =>
  layout?.layout?.pageBreakBefore === true
    ? { ...layout, layout: { ...layout.layout, pageBreakBefore: false } }
    : layout;

/**
 * A paragraph as blocks. An equation paragraph (`m:oMathPara`) outside a heading becomes a
 * formula block of its own, splitting the text around it; one that does not fit a formula
 * node is read in the line, where its LaTeX stays as text and is counted. With `basic` the
 * block is a paragraph of that LaTeX.
 */
function paragraphNodes(
  kind: Kind,
  runs: readonly Run[],
  reader: Reader,
  layout?: ParagraphLayout,
): DocumentNodeV5[] {
  const fits = (run: Run): run is { formula: string; display: true } =>
    "formula" in run &&
    run.display &&
    kind.kind !== "heading" &&
    isAllowedTrimmedText(cleanText(run.formula).trim(), MAX_FORMULA_TEX_CODE_POINTS);
  if (!runs.some(fits)) return [paragraphNode(kind, runs, reader, layout)];
  const nodes: DocumentNodeV5[] = [];
  let buffer: Run[] = [];
  let own = kind;
  const flush = () => {
    if (buffer.length === 0) return;
    // Only the first block starts on the new page; an equation before it cannot carry the break.
    const node = paragraphNode(own, buffer, reader, nodes.length === 0 ? layout : goingOn(layout));
    buffer = [];
    if (node.type === "paragraph" && !says(node.children)) return;
    nodes.push(node);
    // Text after an equation is no new list item or heading.
    if (own.kind !== "quote") own = { kind: "paragraph" };
  };
  for (const run of runs) {
    if (fits(run)) {
      flush();
      if (reader.basic) {
        nodes.push(paragraphNode({ kind: "paragraph" }, [run], reader));
        continue;
      }
      const tex = cleanText(run.formula).trim();
      nodes.push({ type: "formula", id: newNodeId(reader.uuid), tex });
    } else buffer.push(run);
  }
  flush();
  return nodes;
}

/** A sink that only gathers plain text (a table cell, a footnote); a nested table is flattened. */
function textSink(
  parts: string[],
  omit: Omit,
  place: Exclude<Place, "body">,
  formatting?: Formatting,
  lists?: V4Sink["lists"],
  cites = false,
): V4Sink {
  const sink: V4Sink = {
    omit,
    footnote: place === "footnote",
    ...(cites ? { cite: KEEP_CITATION_TEXT } : {}),
    // An item in a cell is counted as Word counts it, so the list goes on right after the table.
    ...(lists === undefined ? {} : { lists }),
    ...(formatting === undefined ? {} : { formatting }),
    other: (element, runs) =>
      countOther(
        element,
        omit,
        undefined,
        runs === undefined ? undefined : (equation) => takeEquation(equation, runs, omit),
      ),
    paragraph: (kind, runs) => {
      formatting?.text(kind, runs, place);
      parts.push(plainText(runs, omit));
    },
    table: (table, context) => {
      omit("table");
      readBlocks(table, { ...context, v4: sink });
    },
  };
  return sink;
}

const spanOf = (value: string | undefined, min: number) =>
  value !== undefined && /^[0-9]+$/u.test(value)
    ? Math.max(Math.min(Number(value), MAX_TABLE_CELLS + 1), min)
    : min;

/**
 * A table of only rows and cells as a v4 table, or null when it holds more
 * than v4 can say. The cells are read with the same walk as v2.
 */
function tableNode(table: XmlElement, context: Context, omit: Omit): TableNode | null {
  type Placed = { row: number; column: number; span: number; text: string; vMerge?: string };
  const placed: Placed[] = [];
  let width = 0;
  let header = false;
  const rows = elementsOf(table).filter((child) => isW(child, "tr"));
  if (rows.length === 0 || rows.length > MAX_TABLE_CELLS) return null;
  const maxWidth = Math.floor(MAX_TABLE_CELLS / rows.length);
  const { formatting, lists, cite } = context.v4 ?? {};
  const { comments } = context;
  let r = -1;
  for (const tr of elementsOf(table)) {
    if (!isW(tr, "tr")) {
      comments?.marker(tr);
      continue;
    }
    r += 1;
    const trPr = childW(tr, "trPr");
    const repeat = trPr === undefined ? undefined : childW(trPr, "tblHeader");
    if (r === 0 && repeat !== undefined)
      header = !["0", "false", "off"].includes(valOf(repeat) ?? "1");
    let column = spanOf(valOf(trPr === undefined ? undefined : childW(trPr, "gridBefore")), 0);
    for (const tc of elementsOf(tr)) {
      if (!isW(tc, "tc")) {
        comments?.marker(tc);
        continue;
      }
      const tcPr = childW(tc, "tcPr");
      const span = spanOf(valOf(tcPr === undefined ? undefined : childW(tcPr, "gridSpan")), 1);
      if (column + span > maxWidth) return null;
      const vMergeElement = tcPr === undefined ? undefined : childW(tcPr, "vMerge");
      const texts: string[] = [];
      const cell = textSink(texts, omit, "cell", formatting, lists, cite !== undefined);
      readBlocks(tc, { ...context, v4: cell });
      const text = nfcOf(texts.join(" ").trim());
      if (text !== "" && !isAllowedText(text, MAX_TABLE_CELL_CODE_POINTS)) return null;
      placed.push({
        row: r,
        column,
        span,
        text,
        ...(vMergeElement === undefined ? {} : { vMerge: valOf(vMergeElement) ?? "continue" }),
      });
      column += span;
    }
    column += spanOf(valOf(trPr === undefined ? undefined : childW(trPr, "gridAfter")), 0);
    if (column > maxWidth) return null;
    width = Math.max(width, column);
  }
  if (width === 0) return null;
  const grid = rows.map(() => Array.from({ length: width }, () => ""));
  const merges: TableMerge[] = [];
  /** Open vertical merges by their first column. */
  const open = new Map<number, TableMerge>();
  for (const cell of placed) {
    const above = open.get(cell.column);
    if (
      cell.vMerge === "continue" &&
      above !== undefined &&
      above.columnSpan === cell.span &&
      above.row + above.rowSpan === cell.row
    ) {
      above.rowSpan += 1;
      if (cell.text !== "") {
        const anchor = grid[above.row]!;
        const joined = nfcOf(`${anchor[above.column]} ${cell.text}`.trim());
        if (!isAllowedText(joined, MAX_TABLE_CELL_CODE_POINTS)) return null;
        anchor[above.column] = joined;
      }
      continue;
    }
    for (const [column, merge] of open) {
      if (column < cell.column + cell.span && cell.column < column + merge.columnSpan)
        open.delete(column);
    }
    grid[cell.row]![cell.column] = cell.text;
    const merge = { row: cell.row, column: cell.column, rowSpan: 1, columnSpan: cell.span };
    merges.push(merge);
    if (cell.vMerge === "restart") open.set(cell.column, merge);
  }
  const spanning = merges
    .filter((m) => m.rowSpan * m.columnSpan > 1)
    .sort((a, b) => a.row - b.row || a.column - b.column)
    .map(({ column, columnSpan, row, rowSpan }) => ({ column, columnSpan, row, rowSpan }));
  return {
    type: "table",
    id: CHECK_ID as TableNode["id"],
    rows: grid,
    header,
    stripes: false,
    landscape: false,
    ...(spanning.length > 0 ? { merges: spanning } : {}),
  };
}

function isSimpleTable(table: XmlElement): boolean {
  return elementsOf(table).every(
    (child) =>
      child.ns !== W_NS ||
      (!TABLE_LEVEL_BLOCKS.has(child.local) &&
        (child.local !== "tr" ||
          elementsOf(child).every(
            (cell) => cell.ns !== W_NS || !ROW_LEVEL_BLOCKS.has(cell.local),
          ))),
  );
}

/** The footnote texts by id, each read once and only when referenced. */
function footnoteReader(
  footnotes: XmlElement | null,
  stylesPart: XmlElement | null,
  omit: Omit,
  formatting: Formatting | undefined,
  cites: boolean,
): (id: string) => string | null {
  const byId = new Map<string, XmlElement>();
  if (footnotes !== null && isW(footnotes, "footnotes")) {
    for (const note of elementsOf(footnotes)) {
      const id = attributeOf(note, W_NS, "id");
      const type = attributeOf(note, W_NS, "type");
      if (!isW(note, "footnote") || id === undefined || LAYOUT_FOOTNOTES.has(type ?? "")) continue;
      if (!byId.has(id)) byId.set(id, note);
    }
  }
  const cache = new Map<string, string | null>();
  // Styles only name block kinds. A footnote gives text alone, so only the counts need them.
  let styles: Context["styles"] | undefined;
  return (id) => {
    if (cache.has(id)) return cache.get(id)!;
    const note = byId.get(id);
    let text: string | null = null;
    if (note !== undefined) {
      const parts: string[] = [];
      const saved = formatting?.save();
      styles ??= formatting === undefined ? new Map() : readStyles(stylesPart);
      // Its own walk: footnote traces never enter the traces of the main part (as v1).
      readBlocks(note, {
        styles,
        fields: { open: undefined },
        traces: { insertion: 0, deletion: 0 },
        blocks: [],
        uuid: undefined,
        v4: textSink(parts, omit, "footnote", formatting, undefined, cites),
      });
      // Each end of a paragraph becomes a space.
      formatting?.lose("lineBreak", parts.filter((part) => part.trim() !== "").length - 1);
      const joined = nfcOf(parts.join(" ").trim());
      text = isAllowedTrimmedText(joined, MAX_FOOTNOTE_TEXT_CODE_POINTS) ? joined : null;
      // A footnote left out whole is counted as one, not by its formatting too.
      if (text === null && saved !== undefined) formatting?.restore(saved);
    }
    cache.set(id, text);
    return text;
  };
}

/** null when the main part is not a WordprocessingML document (Strict OOXML included). */
export function convertDocumentV4(
  parts: DocxParts,
  uuid?: () => string,
  maxBytes = MAX_EVIDENCE_SEGMENT_BYTES,
  images?: ImageSink,
  lists = false,
  basic = false,
  /**
   * Only the text marks and paragraph fields the preview-lists and review routes publish: no
   * `strike`, `sup`, `sub`, look, `align` or `indent` in the content; they are counted as left out.
   */
  narrow = false,
  /** Reads the citations; the id of a source by its record (citations.ts). */
  sourceId?: (record: string) => string,
  /** Line breaks, tabs, tab stops and horizontal rules (V4Sink.lines); only with `lists`. */
  lines = false,
): ConvertedV4 | "CONTENT_TOO_LARGE" | null {
  const counts = new Map<ImportOmittedKindV2, number>();
  const omit: Omit = (kind) => counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const blocks: DocumentNodeV5[] = [];
  const run = createListRun();
  let size = jsonBytes({ schemaVersion: lists ? 5 : 4, nodes: [], sources: [] });
  const charge: Charge = (bytes) => {
    size += bytes;
    if (size > maxBytes) throw new OutputTooLarge();
  };
  const emit = (node: DocumentNodeV5, envelopeBytes: number) => {
    charge(envelopeBytes + (blocks.length === 0 ? 0 : 1));
    run.push(node);
    blocks.push(node);
  };
  const citations =
    sourceId === undefined
      ? undefined
      : createCitationReader(sourceId, (source) => charge(jsonBytes(source) + 1));
  const formatting = lists ? createFormatting(parts.styles) : undefined;
  const reader: Reader = {
    omit,
    uuid,
    charge,
    basic,
    lines,
    footnote: footnoteReader(
      parts.footnotes,
      parts.styles,
      omit,
      formatting,
      sourceId !== undefined,
    ),
  };

  // Pictures and rules met while a paragraph is read follow it as blocks (main body only).
  const pending: (ImageNode | HorizontalRuleNode)[] = [];
  const rule = () => void pending.push({ type: "horizontalRule", id: newNodeId(uuid) });
  const linkTo = (link: XmlElement): string | undefined => {
    const target = parts.link?.(attributeOf(link, R_NS, "id") ?? "");
    const anchor = attributeOf(link, W_NS, "anchor");
    const href =
      target === undefined || anchor === undefined || target.includes("#")
        ? target
        : `${target}#${anchor}`;
    return isLinkHref(href) ? href : undefined;
  };
  // The paragraphs in the style of a caption, and whether the one being read is such.
  const captions = new Set<string>();
  let captioned = false;
  const hashes: PictureHashes = { references: 0, byPart: new WeakMap() };
  const take =
    images === undefined && !lines
      ? undefined
      : (graphic: XmlElement): boolean => {
          if (lines && contains(graphic, isRule)) {
            rule();
            return true;
          }
          if (images === undefined) return false;
          const node = takePicture(graphic, parts, images, uuid, hashes);
          if (node === null) return false;
          pending.push(node);
          return true;
        };
  const flushImages = () => {
    for (const node of pending.splice(0)) emit(node, jsonBytes(node));
  };

  const listed = lists ? createLists(parts.numbering, !narrow) : undefined;
  const ownStyles = lists && !narrow ? createOwnStyles(parts.styles, uuid, lines) : undefined;
  const comments = lists ? commentsOf(parts) : undefined;
  const sink: V4Sink = {
    omit,
    ...(listed === undefined ? {} : { lists: listed }),
    ...(formatting === undefined ? {} : { formatting }),
    ...(citations === undefined ? {} : { cite: citations.cite }),
    other: (element, runs) =>
      countOther(
        element,
        omit,
        take,
        runs === undefined ? undefined : (equation) => takeEquation(equation, runs, omit),
      ),
    layout: lists && !narrow,
    ...(lines ? { lines, rule, linkTo, caption: () => void (captioned = true) } : {}),
    ...(ownStyles === undefined ? {} : { ownStyles }),
    narrow,
    paragraph: (kind, runs, layout) => {
      formatting?.text(kind, runs, "body");
      const nodes = paragraphNodes(kind, runs, reader, layout).map((node) =>
        kind.kind === "orderedItem" ? run.numbered(node, kind.number) : node,
      );
      // A paragraph that only held a picture says nothing beside it.
      const first = nodes[0];
      if (captioned && nodes.length === 1 && first !== undefined) captions.add(first.id);
      captioned = false;
      const bare =
        nodes.length === 1 &&
        first !== undefined &&
        first.type === "paragraph" &&
        first.children.length === 0;
      const shown = bare && pending.length > 0 ? pending[0] : first;
      if (shown !== undefined) comments?.placed(shown.id);
      const broken =
        !(bare && pending.length > 0) &&
        first !== undefined &&
        "layout" in first &&
        first.layout?.pageBreakBefore === true;
      // A break no block carries is left out, and is counted.
      if (layout?.layout?.pageBreakBefore === true && !broken) formatting?.lose("pageBreak");
      if (!(bare && pending.length > 0)) {
        for (const node of nodes) {
          // The inline nodes and their separators were counted as they were emitted.
          if (node.type === "formula") emit(node, jsonBytes(node));
          else emit(node, jsonBytes({ ...node, children: [] }));
        }
      }
      flushImages();
    },
    table: (table, context) => {
      if (isSimpleTable(table)) {
        // A table that fails v4 is read again as paragraphs: every count is put back first.
        const saved = {
          insertion: context.traces.insertion,
          deletion: context.traces.deletion,
          field: context.fields.open,
          counts: new Map(counts),
          formatting: formatting?.save(),
          comments: comments?.save(),
        };
        for (const child of elementsOf(table)) {
          if (child.ns !== W_NS) countOther(child, omit);
          else if (child.local === "tr")
            elementsOf(child).forEach((c) => c.ns !== W_NS && countOther(c, omit));
        }
        const node = tableNode(table, context, omit);
        const document = { schemaVersion: 4, nodes: node === null ? [] : [node], sources: [] };
        if (node !== null && validateDocumentV4(document).ok) {
          // Measure scalar values without serializing an entire grid or counting a discarded table.
          for (const row of node.rows) {
            charge(2 + row.length - 1);
            for (const text of row) charge(jsonBytes(text));
          }
          charge(node.rows.length - 1);
          const output = { ...node, id: newNodeId(uuid) };
          emit(output, jsonBytes({ ...output, rows: [] }));
          comments?.placed(output.id);
          return;
        }
        context.traces.insertion = saved.insertion;
        context.traces.deletion = saved.deletion;
        context.fields.open = saved.field;
        counts.clear();
        saved.counts.forEach((count, kind) => counts.set(kind, count));
        if (saved.formatting !== undefined) formatting?.restore(saved.formatting);
        saved.comments?.();
      }
      omit("table");
      readBlocks(table, context);
    },
  };
  try {
    const walked = walkDocument(parts, uuid, sink, comments);
    if (walked === null) return null;
    flushImages();
    if (blocks.length === 0) {
      const node = { type: "paragraph" as const, id: newNodeId(uuid), children: [] };
      emit(node, jsonBytes(node));
    }
    const commented = commentCount(parts.comments);
    if (commented > 0) counts.set("comment", commented);
    if (parts.headersFooters > 0) counts.set("headerFooter", parts.headersFooters);
    const points = comments?.result() ?? NO_COMMENTS;
    return {
      nodes: withCaptions(
        blocks,
        captions,
        new Set(points.comments.map(({ nodeId }) => nodeId)),
        counts,
      ),
      paragraphStyles: ownStyles?.all() ?? [],
      sources: citations?.sources ?? [],
      traces: walked.traces,
      omitted: IMPORT_OMITTED_KINDS_V2.filter((kind) => counts.has(kind)).map((omittedKind) => ({
        omittedKind,
        count: counts.get(omittedKind)!,
      })),
      formattingOmitted: formatting?.omitted() ?? [],
      comments: points,
    };
  } catch (error) {
    if (!(error instanceof OutputTooLarge || error instanceof TextOutOfBounds)) throw error;
    return "CONTENT_TOO_LARGE";
  }
}
