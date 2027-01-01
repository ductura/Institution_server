// A table of the submitted work in the PDF of the Merlin package: columns of the same widths as in
// the DOCX, merged areas, fills and the same grid of lines. A long table goes on over the pages with
// its heading row repeated, and no line of its text is cut. The text of a cell stands together in the
// file, also of one merged over several rows, so a program that reads the file gets it whole.
import { rgb, type PDFFont, type PDFPage, type RGB } from "@cantoo/pdf-lib";

import {
  cellPlacesOf,
  gridOf,
  STRIPE_FILL,
  type CellPlace,
  type ExportBlock,
} from "../../export/index.ts";

import type { Steps } from "./steps.ts";

export type TableBlock = Extract<ExportBlock, { kind: "table" }>;

/** The page being written: `y` is where the next thing starts, `bottom` where the page ends. */
export type Sheet = {
  readonly page: PDFPage;
  readonly y: number;
  readonly left: number;
  readonly bottom: number;
  /** The height of an empty page between its margins. */
  readonly full: number;
  readonly moveTo: (y: number) => void;
  readonly newPage: () => void;
};

/** How the document writes text: its characters, and the lines of a text in a width. */
export type Writer = {
  readonly font: PDFFont;
  readonly ink: RGB;
  readonly printable: (text: string) => string;
  readonly wrap: (text: string, size: number, width: number) => string[];
};

type Cell = {
  /** The same for every row of a merged area. */
  readonly area: number;
  readonly x: number;
  readonly width: number;
  readonly lines: readonly string[];
  readonly fill?: string;
  readonly align?: "center" | "right";
  readonly valign?: "center" | "bottom";
  /** The area begins, or ends, in this row. */
  readonly begins: boolean;
  readonly ends: boolean;
};
/** `count` is the lines of its tallest cell; every line of the table stands in one of its rows. */
type Row = { readonly count: number; readonly cells: readonly Cell[] };

export type TableLayout = {
  readonly rows: readonly Row[];
  readonly header: boolean;
  readonly width: number;
  readonly offset?: number;
  readonly size: number;
  readonly line: number;
  /** v5 §2.25; without it every line is drawn. */
  readonly lines?: "noVertical" | "none" | "outer" | "three";
};

const PAD = 4;
/** The space beside the text; a very narrow column keeps most of its width for the text. */
const padOf = (width: number): number => Math.min(PAD, width / 6);
/** The lines of the DOCX: half a point, grey. */
const RULE = 0.5;
const RULE_COLOR = rgb(0.5, 0.5, 0.5);
const LARGEST = 11;
const SMALLEST = 7;
const LINE_HEIGHT = 1.36;
/** A row taller than a page starts where at least this many of its lines fit. */
const FEWEST_LINES = 3;
/** A taller heading row is written once. */
const REPEATED_SHARE = 1 / 3;

const add = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0);
const colorOf = (hex: string): RGB => {
  const part = (at: number) => Number.parseInt(hex.slice(at, at + 2), 16) / 255;
  return rgb(part(1), part(3), part(5));
};

/**
 * The size of the text: the largest at which the words fit their columns whole. A word too long
 * even for the smallest size (a web address) is split, and the others keep their size.
 */
function* sizeOf(font: PDFFont, texts: readonly { text: string; room: number }[]): Steps<number> {
  let size = LARGEST;
  for (const { text, room } of texts) {
    yield;
    for (const word of text.split(" ")) {
      const fits = Math.floor((2 * room) / (font.widthOfTextAtSize(word, 1) || 1)) / 2;
      if (fits >= SMALLEST) size = Math.min(size, fits);
    }
  }
  return size;
}

/** What each row holds, before anything is drawn. */
export function* layoutTable(block: TableBlock, width: number, writer: Writer): Steps<TableLayout> {
  const columns = block.rows[0]?.length ?? 1;
  // The widths of the DOCX, which counts in twips.
  const grid = gridOf(block, columns, Math.floor(width * 20)).map((twips) => twips / 20);
  const edges = [0];
  for (const column of grid) edges.push(edges.at(-1)! + column);
  const fills = new Map(block.cellFills.map((f) => [`${f.row},${f.column}`, f.color]));
  const covered = new Set<string>();
  const merges = new Map(block.merges.map((m) => [`${m.row},${m.column}`, m]));
  for (const m of block.merges)
    for (let r = m.row; r < m.row + m.rowSpan; r += 1)
      for (let c = m.column; c < m.column + m.columnSpan; c += 1)
        if (r !== m.row || c !== m.column) covered.add(`${r},${c}`);

  const placeOf = cellPlacesOf(block);
  const cells = [];
  for (const [r, row] of block.rows.entries()) {
    for (const [c, text] of row.entries()) {
      yield;
      const at = `${r},${c}`;
      if (covered.has(at)) continue;
      const { rowSpan = 1, columnSpan = 1 } = merges.get(at) ?? {};
      const heading = block.header && r === 0;
      const striped = block.stripes && !heading && (r - (block.header ? 1 : 0)) % 2 === 1;
      const fill =
        fills.get(at) ??
        (heading ? block.headerFill : undefined) ??
        (striped ? STRIPE_FILL : undefined);
      const wide = edges[c + columnSpan]! - edges[c]!;
      const room = Math.max(1, wide - 2 * padOf(wide));
      const placed = placeOf(r, c);
      // A number on the decimal separator stands at the right here.
      const place: CellPlace =
        !heading && block.decimalColumns?.includes(c) ? { ...placed, horizontal: "right" } : placed;
      const shown = writer.printable(text);
      cells.push({ r, rowSpan, x: edges[c]!, wide, room, fill, place, text: shown });
    }
  }
  const size = yield* sizeOf(writer.font, cells);
  const wrapped = [];
  for (const cell of cells) {
    yield;
    wrapped.push({ ...cell, lines: writer.wrap(cell.text, size, cell.room) });
  }

  const counts = block.rows.map((_row, r) =>
    Math.max(1, Math.ceil(((block.rowHeights?.[r] ?? 0) - 2 * PAD) / (size * LINE_HEIGHT))),
  );
  // The text of an area that starts in the heading row stays in it, so it is repeated whole.
  const alone = (cell: { r: number; rowSpan: number }) =>
    cell.rowSpan === 1 || (block.header && cell.r === 0);
  for (const cell of wrapped)
    if (alone(cell)) counts[cell.r] = Math.max(counts[cell.r]!, cell.lines.length);
  // An area over several rows fills them in turn; its last row grows for what is left.
  for (const { r, rowSpan, lines } of wrapped.filter((cell) => !alone(cell))) {
    const held = add(counts.slice(r, r + rowSpan));
    counts[r + rowSpan - 1]! += Math.max(0, lines.length - held);
  }

  const rows = counts.map((count) => ({ count, cells: [] as Cell[] }));
  for (const [area, cell] of wrapped.entries()) {
    let from = 0;
    for (let r = cell.r; r < cell.r + cell.rowSpan; r += 1) {
      const to = from + counts[r]!;
      rows[r]!.cells.push({
        area,
        x: cell.x,
        width: cell.wide,
        lines: cell.lines.slice(from, to),
        ...(cell.fill === undefined ? {} : { fill: cell.fill }),
        ...(cell.place.horizontal === "left" ? {} : { align: cell.place.horizontal }),
        ...(cell.place.vertical === "top" ? {} : { valign: cell.place.vertical }),
        begins: r === cell.r,
        ends: r === cell.r + cell.rowSpan - 1,
      });
      from = to;
    }
  }
  return {
    rows,
    header: block.header,
    width: edges.at(-1)!,
    ...(block.align
      ? { offset: (width - edges.at(-1)!) * (block.align === "center" ? 0.5 : 1) }
      : {}),
    size,
    line: size * LINE_HEIGHT,
    ...(block.lineStyle ? { lines: block.lineStyle } : {}),
  };
}

const heightOf = (table: TableLayout, count: number): number => count * table.line + 2 * PAD;

/** The heading row, when it is written again on every page the table goes on to. */
function repeatedOf(table: TableLayout, full: number): Row | undefined {
  const heading = table.header && table.rows.length > 1 ? table.rows[0]! : undefined;
  return heading !== undefined && heightOf(table, heading.count) <= full * REPEATED_SHARE
    ? heading
    : undefined;
}

/**
 * Whether row `r` stays whole: it fits an empty page under the heading row, and the first rows also
 * under the caption (`caption` is its height), so they never part from it.
 */
function staysWhole(table: TableLayout, r: number, full: number, caption: number): boolean {
  const heading = repeatedOf(table, full);
  const above = heading !== undefined && r > 0 ? heightOf(table, heading.count) : 0;
  const first = r <= (heading === undefined ? 0 : 1);
  return heightOf(table, table.rows[r]!.count) <= full - above - (first ? caption : 0);
}

/** The height the caption needs under it: the heading row and the row after it. */
export function headOf(table: TableLayout, full: number, caption: number): number {
  const rows = table.rows.slice(0, repeatedOf(table, full) === undefined ? 1 : 2);
  return add(
    rows.map(({ count }, r) =>
      heightOf(table, staysWhole(table, r, full, caption) ? count : Math.min(count, FEWEST_LINES)),
    ),
  );
}

/** Lines `from` to `from + count` of a row, with their top at `y`. */
type Part = {
  readonly row: Row;
  readonly from: number;
  readonly count: number;
  readonly y: number;
};

/** Draws the parts of the table that stand on one page. */
function* drawPart(
  sheet: Sheet,
  table: TableLayout,
  writer: Writer,
  parts: readonly Part[],
): Steps {
  const { page } = sheet;
  const left = sheet.left + (table.offset ?? 0);
  const { size, line } = table;
  const stroke = (x: number, y: number, toX: number, toY: number) =>
    page.drawLine({
      start: { x: left + x, y },
      end: { x: left + toX, y: toY },
      thickness: RULE,
      color: RULE_COLOR,
    });
  const placed = parts.flatMap((part, i) =>
    part.row.cells.map((cell) => ({
      cell,
      part: i,
      top: part.y,
      bottom: part.y - heightOf(table, part.count),
      lines: cell.lines.slice(part.from, part.from + part.count),
      // The page closes what goes on over it.
      opens: i === 0 || (cell.begins && part.from === 0),
      closes: i === parts.length - 1 || (cell.ends && part.from + part.count === part.row.count),
    })),
  );
  // The fills first, so none covers a line.
  for (const { cell, top, bottom } of placed)
    if (cell.fill !== undefined)
      page.drawRectangle({
        x: left + cell.x,
        y: bottom,
        width: cell.width,
        height: top - bottom,
        color: colorOf(cell.fill),
      });
  const { lines: drawn } = table;
  // With a frame or three lines only the edges of what stands on the page are drawn across.
  const edgesOnly = drawn === "outer" || drawn === "three";
  for (const { cell, part, top, bottom, opens, closes } of placed) {
    if (drawn === "none") break;
    const right = cell.x + cell.width;
    const underHeading = drawn === "three" && table.header && parts[part]!.row === table.rows[0];
    if (edgesOnly ? part === 0 : opens) stroke(cell.x, top, right, top);
    if (edgesOnly ? part === parts.length - 1 || underHeading : closes)
      stroke(cell.x, bottom, right, bottom);
    if (drawn === "noVertical" || drawn === "three") continue;
    if (cell.x === 0) stroke(0, top, 0, bottom);
    if (drawn !== "outer" || Math.abs(right - table.width) < 0.01)
      stroke(right, top, right, bottom);
  }
  const written = new Map<number, { cell: Cell; top: number; bottom: number; lines: string[] }>();
  for (const { cell, top, bottom, lines } of placed) {
    const known = written.get(cell.area);
    if (known === undefined) written.set(cell.area, { cell, top, bottom, lines: [...lines] });
    else {
      known.lines.push(...lines);
      known.bottom = bottom;
    }
  }
  for (const { cell, top: edge, bottom, lines } of written.values()) {
    yield;
    // The height the text leaves free in the part of the area that stands on this page.
    const spare = Math.max(0, edge - bottom - 2 * PAD - lines.length * line);
    const top =
      cell.valign === undefined ? edge : edge - spare * (cell.valign === "center" ? 0.5 : 1);
    // One text of all its lines: drawn one by one they would make the file many times larger.
    const text = lines.join("\n");
    if (cell.align) {
      for (const [i, value] of lines.entries()) {
        if (value === "") continue;
        const pad = padOf(cell.width);
        const free = Math.max(0, cell.width - 2 * pad - writer.font.widthOfTextAtSize(value, size));
        page.drawText(value, {
          x: left + cell.x + pad + free * (cell.align === "center" ? 0.5 : 1),
          y: top - PAD - size - i * line,
          size,
          font: writer.font,
          color: writer.ink,
        });
      }
    } else if (text !== "")
      page.drawText(text, {
        x: left + cell.x + padOf(cell.width),
        y: top - PAD - size,
        size,
        lineHeight: line,
        font: writer.font,
        color: writer.ink,
      });
  }
}

/**
 * Draws the table from `sheet.y` down. `caption` and `source` are the heights of the texts above
 * and below it, which stay with its first and its last row.
 */
export function* drawTable(
  sheet: Sheet,
  table: TableLayout,
  writer: Writer,
  caption: number,
  source: number,
): Steps {
  const { rows, line } = table;
  const repeated = repeatedOf(table, sheet.full);
  let parts: Part[] = [];
  const put = (row: Row, from: number, count: number) => {
    parts.push({ row, from, count, y: sheet.y });
    sheet.moveTo(sheet.y - heightOf(table, count));
  };
  /** Draws what stands on this page and goes on on the next one. */
  function* next(r: number): Steps {
    if (parts.length > 0) yield* drawPart(sheet, table, writer, parts);
    parts = [];
    sheet.newPage();
    if (repeated !== undefined && r > 0) put(repeated, 0, repeated.count);
  }

  for (const [r, row] of rows.entries()) {
    const whole = heightOf(table, row.count);
    if (staysWhole(table, r, sheet.full, caption)) {
      const above = repeated !== undefined && r > 0 ? heightOf(table, repeated.count) : 0;
      const after = r === rows.length - 1 && above + whole + source <= sheet.full ? source : 0;
      if (sheet.y - whole - after < sheet.bottom && parts.length > (repeated ? 1 : 0))
        yield* next(r);
      put(row, 0, row.count);
      continue;
    }
    for (let from = 0; from < row.count;) {
      const fit = Math.floor((sheet.y - sheet.bottom - 2 * PAD) / line);
      if (fit < Math.min(FEWEST_LINES, row.count - from)) {
        yield* next(r);
        continue;
      }
      const count = Math.min(fit, row.count - from);
      put(row, from, count);
      from += count;
    }
  }
  yield* drawPart(sheet, table, writer, parts);
}
