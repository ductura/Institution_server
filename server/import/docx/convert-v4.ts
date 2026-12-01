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
// - what the content leaves out is counted by kind (comments, endnotes,
//   equations, field codes, footnotes, headers and footers, images, tables,
//   text boxes). Only kinds and numbers, never text, author or date.
import {
  isAllowedText,
  isAllowedTrimmedText,
  MAX_EVIDENCE_SEGMENT_BYTES,
  MAX_FOOTNOTE_TEXT_CODE_POINTS,
  MAX_TABLE_CELLS,
  MAX_TABLE_CELL_CODE_POINTS,
  newNodeId,
  validateDocumentV4,
  type DocumentNodeV4,
  type InlineNodeV4,
  type MarkV4,
  type TableMerge,
  type TableNode,
  type TextNodeV4,
} from "../../domain/index.ts";
import {
  IMPORT_OMITTED_KINDS_V2,
  type ImportOmittedKindV2,
  type ImportOmittedV2,
  type ImportTraceV1,
} from "../../contracts/index.ts";

import {
  childW,
  cleanText,
  commentCount,
  isW,
  readBlocks,
  valOf,
  W_NS,
  walkDocument,
  type BlockKind,
  type Context,
  type Run,
  type V4Sink,
} from "./convert.ts";
import type { DocxParts } from "./package.ts";
import { attributeOf, elementsOf, type XmlElement } from "./xml.ts";

const MC_NS = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const MATH_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math";
const VML_NS = "urn:schemas-microsoft-com:vml";
const WPS_NS = "http://schemas.microsoft.com/office/word/2010/wordprocessingShape";
/** A valid id that only stands in while a table is checked; never in the content. */
const CHECK_ID = "00000000-0000-4000-8000-000000000000";
/** Footnotes Word keeps for its own layout, never referenced from the text. */
const LAYOUT_FOOTNOTES = new Set(["separator", "continuationSeparator", "continuationNotice"]);
/** Children of a table, or of its rows, that only the v2 walk reads correctly. */
const TABLE_LEVEL_BLOCKS = new Set(["p", "tbl", "tc", "sdt", "customXml", "ins", "del"]);
const ROW_LEVEL_BLOCKS = new Set(["p", "tbl", "tr", "sdt", "customXml", "ins", "del"]);

export type ConvertedV4 = {
  readonly nodes: DocumentNodeV4[];
  readonly traces: ImportTraceV1[];
  readonly omitted: ImportOmittedV2[];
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
const isAlternate = (e: XmlElement) => e.ns === MC_NS && e.local === "AlternateContent";

function alternateBranch(element: XmlElement): XmlElement | undefined {
  return elementsOf(element).find(
    (child) =>
      child.ns === MC_NS &&
      (child.local === "Choice" || child.local === "Fallback") &&
      contains(child, (descendant) => isEquation(descendant) || isGraphic(descendant)),
  );
}

/** Counts one representation of alternate content and one graphic per wrapper. */
function countOther(element: XmlElement, omit: Omit): void {
  if (isEquation(element)) {
    omit("equation");
    return;
  }
  if (isAlternate(element)) {
    let graphic: "image" | "textBox" | undefined;
    const visit = (part: XmlElement): void => {
      if (isAlternate(part)) {
        const branch = alternateBranch(part);
        if (branch !== undefined) visit(branch);
      } else if (isEquation(part)) omit("equation");
      else if (isGraphic(part)) {
        if (contains(part, isTextBox)) graphic = "textBox";
        else graphic ??= "image";
      } else elementsOf(part).forEach(visit);
    };
    visit(element);
    if (graphic !== undefined) omit(graphic);
    return;
  }
  if (!isGraphic(element)) return;
  omit(isTextBox(element) || contains(element, isTextBox) ? "textBox" : "image");
}

/** The text runs joined, without footnote references (each counted as left out). */
function plainText(runs: readonly Run[], omit: Omit): string {
  let text = "";
  for (const run of runs) {
    if ("text" in run) text += cleanText(run.text);
    else omit("footnote");
  }
  return text;
}

type Reader = {
  readonly omit: Omit;
  readonly uuid: (() => string) | undefined;
  readonly footnote: (id: string) => string | null;
  readonly charge: Charge;
};

function inlineNodes(runs: readonly Run[], reader: Reader, atoms: boolean): InlineNodeV4[] {
  const nodes: InlineNodeV4[] = [];
  let group: { marks: MarkV4[]; parts: string[] } | undefined;
  const emit = (node: InlineNodeV4) => {
    reader.charge(jsonBytes(node) + (nodes.length === 0 ? 0 : 1));
    nodes.push(node);
  };
  const flush = () => {
    if (group === undefined) return;
    emit({ type: "text", text: group.parts.join("").normalize("NFC"), marks: group.marks });
    group = undefined;
  };
  for (const run of runs) {
    if (!("text" in run)) {
      const text = atoms ? reader.footnote(run.footnote) : null;
      if (text === null) reader.omit("footnote");
      else {
        flush();
        emit({ type: "footnote", text });
      }
      continue;
    }
    const text = cleanText(run.text);
    if (text === "") continue;
    const marks: MarkV4[] = [...run.marks, "imported"];
    if (group === undefined || group.marks.join() !== marks.join()) {
      flush();
      group = { marks, parts: [] };
    }
    group.parts.push(text);
  }
  flush();
  return nodes;
}

function paragraphNode(kind: BlockKind, runs: readonly Run[], reader: Reader) {
  const heading = kind.kind === "heading";
  const children = inlineNodes(runs, reader, !heading);
  const id = newNodeId(reader.uuid);
  // As in v2: an empty heading or list item says nothing; an empty paragraph keeps the spacing.
  if (children.length === 0 || kind.kind === "paragraph") {
    return { type: "paragraph" as const, id, children };
  }
  if (kind.kind === "heading") {
    return { type: "heading" as const, id, level: kind.level, children: children as TextNodeV4[] };
  }
  return { type: kind.kind, id, children };
}

/** A sink that only gathers plain text (a table cell, a footnote); a nested table is flattened. */
function textSink(parts: string[], omit: Omit): V4Sink {
  const sink: V4Sink = {
    omit,
    other: (element) => countOther(element, omit),
    paragraph: (_kind, runs) => parts.push(plainText(runs, omit)),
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
  for (const [r, tr] of rows.entries()) {
    const trPr = childW(tr, "trPr");
    const repeat = trPr === undefined ? undefined : childW(trPr, "tblHeader");
    if (r === 0 && repeat !== undefined)
      header = !["0", "false", "off"].includes(valOf(repeat) ?? "1");
    let column = spanOf(valOf(trPr === undefined ? undefined : childW(trPr, "gridBefore")), 0);
    for (const tc of elementsOf(tr).filter((child) => isW(child, "tc"))) {
      const tcPr = childW(tc, "tcPr");
      const span = spanOf(valOf(tcPr === undefined ? undefined : childW(tcPr, "gridSpan")), 1);
      if (column + span > maxWidth) return null;
      const vMergeElement = tcPr === undefined ? undefined : childW(tcPr, "vMerge");
      const texts: string[] = [];
      readBlocks(tc, { ...context, v4: textSink(texts, omit) });
      const text = texts.join(" ").trim().normalize("NFC");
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
        const joined = `${anchor[above.column]} ${cell.text}`.trim().normalize("NFC");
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
  styles: Context["styles"],
  omit: Omit,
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
  return (id) => {
    if (cache.has(id)) return cache.get(id)!;
    const note = byId.get(id);
    let text: string | null = null;
    if (note !== undefined) {
      const parts: string[] = [];
      // Its own walk: footnote traces never enter the traces of the main part (as v1).
      readBlocks(note, {
        styles,
        fields: [],
        traces: { insertion: 0, deletion: 0 },
        blocks: [],
        uuid: undefined,
        v4: textSink(parts, omit),
      });
      const joined = parts.join(" ").trim().normalize("NFC");
      text = isAllowedTrimmedText(joined, MAX_FOOTNOTE_TEXT_CODE_POINTS) ? joined : null;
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
): ConvertedV4 | "CONTENT_TOO_LARGE" | null {
  const counts = new Map<ImportOmittedKindV2, number>();
  const omit: Omit = (kind) => counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const blocks: DocumentNodeV4[] = [];
  let size = jsonBytes({ schemaVersion: 4, nodes: [], sources: [] });
  const charge: Charge = (bytes) => {
    size += bytes;
    if (size > maxBytes) throw new OutputTooLarge();
  };
  const emit = (node: DocumentNodeV4, envelopeBytes: number) => {
    charge(envelopeBytes + (blocks.length === 0 ? 0 : 1));
    blocks.push(node);
  };
  // Styles only name block kinds; a footnote gives text alone, so it needs none.
  const reader: Reader = {
    omit,
    uuid,
    charge,
    footnote: footnoteReader(parts.footnotes, new Map(), omit),
  };

  const sink: V4Sink = {
    omit,
    other: (element) => countOther(element, omit),
    paragraph: (kind, runs) => {
      const node = paragraphNode(kind, runs, reader);
      // The inline nodes and their separators were counted as they were emitted.
      emit(node, jsonBytes({ ...node, children: [] }));
    },
    table: (table, context) => {
      if (isSimpleTable(table)) {
        // A table that fails v4 is read again as paragraphs: every count is put back first.
        const saved = {
          insertion: context.traces.insertion,
          deletion: context.traces.deletion,
          fields: [...context.fields],
          counts: new Map(counts),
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
          return;
        }
        context.traces.insertion = saved.insertion;
        context.traces.deletion = saved.deletion;
        context.fields.splice(0, context.fields.length, ...saved.fields);
        counts.clear();
        saved.counts.forEach((count, kind) => counts.set(kind, count));
      }
      omit("table");
      readBlocks(table, context);
    },
  };
  try {
    const walked = walkDocument(parts, uuid, sink);
    if (walked === null) return null;
    if (blocks.length === 0) {
      const node = { type: "paragraph" as const, id: newNodeId(uuid), children: [] };
      emit(node, jsonBytes(node));
    }
    const comments = commentCount(parts.comments);
    if (comments > 0) counts.set("comment", comments);
    if (parts.headersFooters > 0) counts.set("headerFooter", parts.headersFooters);
    return {
      nodes: blocks,
      traces: walked.traces,
      omitted: IMPORT_OMITTED_KINDS_V2.filter((kind) => counts.has(kind)).map((omittedKind) => ({
        omittedKind,
        count: counts.get(omittedKind)!,
      })),
    };
  } catch (error) {
    if (!(error instanceof OutputTooLarge)) throw error;
    return "CONTENT_TOO_LARGE";
  }
}
