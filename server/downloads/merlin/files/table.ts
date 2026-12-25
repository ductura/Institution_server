// A table of the submitted work in the PDF of the Merlin package: columns of the same widths as in
// the DOCX, merged areas, fills and three lines (above, under the heading row and below). A long
// table goes on over the pages with its heading row repeated, and no line of its text is cut.
import { rgb, type PDFFont, type PDFPage, type RGB } from "@cantoo/pdf-lib";

import { gridOf, STRIPE_FILL, type ExportBlock } from "../../export/index.ts";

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
  readonly x: number;
  readonly width: number;
  readonly lines: readonly string[];
  readonly fill?: string;
  /** The line under the heading row. */
  readonly underlined: boolean;
};
/** `count` is the lines of its tallest cell; every line of the table stands in one of its rows. */
type Row = { readonly count: number; readonly cells: readonly Cell[] };

export type TableLayout = {
  readonly rows: readonly Row[];
  readonly header: boolean;
  readonly width: number;
  readonly size: number;
  readonly line: number;
};

const PAD = 4;
/** The space beside the text; a very narrow column keeps most of its width for the text. */
const padOf = (width: number): number => Math.min(PAD, width / 6);
const RULE = 0.75;
const LARGEST = 11;
const SMALLEST = 7;
const LINE_HEIGHT = 1.36;
/** A row taller than a page starts where at least this many of its lines fit. */
const FEWEST_LINES = 3;
/** A taller heading row is written once, as in Word. */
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
function sizeOf(font: PDFFont, texts: readonly { text: string; room: number }[]): number {
  let size = LARGEST;
  for (const { text, room } of texts) {
    for (const word of text.split(" ")) {
      const fits = Math.floor((2 * room) / (font.widthOfTextAtSize(word, 1) || 1)) / 2;
      if (fits >= SMALLEST) size = Math.min(size, fits);
    }
  }
  return size;
}

/** What each row holds, before anything is drawn. */
export function layoutTable(block: TableBlock, width: number, writer: Writer): TableLayout {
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

  const cells = block.rows.flatMap((row, r) =>
    row.flatMap((text, c) => {
      const at = `${r},${c}`;
      if (covered.has(at)) return [];
      const { rowSpan = 1, columnSpan = 1 } = merges.get(at) ?? {};
      const heading = block.header && r === 0;
      const striped = block.stripes && !heading && (r - (block.header ? 1 : 0)) % 2 === 1;
      const fill =
        fills.get(at) ??
        (heading ? block.headerFill : undefined) ??
        (striped ? STRIPE_FILL : undefined);
      const wide = edges[c + columnSpan]! - edges[c]!;
      const room = Math.max(1, wide - 2 * padOf(wide));
      return [{ r, rowSpan, x: edges[c]!, wide, room, fill, text: writer.printable(text) }];
    }),
  );
  const size = sizeOf(writer.font, cells);
  const wrapped = cells.map((cell) => ({
    ...cell,
    lines: writer.wrap(cell.text, size, cell.room),
  }));

  const counts = block.rows.map(() => 1);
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
  for (const cell of wrapped) {
    let from = 0;
    for (let r = cell.r; r < cell.r + cell.rowSpan; r += 1) {
      const to = from + counts[r]!;
      rows[r]!.cells.push({
        x: cell.x,
        width: cell.wide,
        lines: cell.lines.slice(from, to),
        ...(cell.fill === undefined ? {} : { fill: cell.fill }),
        underlined: block.header && r === 0 && cell.rowSpan === 1,
      });
      from = to;
    }
  }
  return {
    rows,
    header: block.header,
    width: edges.at(-1)!,
    size,
    line: size * LINE_HEIGHT,
  };
}

const heightOf = (table: TableLayout, count: number): number => count * table.line + 2 * PAD;

/** The height the start of the table needs under its caption: the heading row and one row more. */
export function headOf(table: TableLayout, full: number): number {
  const tall = (count: number) => {
    const whole = heightOf(table, count);
    return whole <= full / 2 ? whole : heightOf(table, Math.min(count, FEWEST_LINES));
  };
  return add(table.rows.slice(0, table.header ? 2 : 1).map((row) => tall(row.count)));
}

/** Draws the table from `sheet.y` down. `after`: the height of the source, kept with the last row. */
export function drawTable(sheet: Sheet, table: TableLayout, writer: Writer, after: number): void {
  const { rows, size, line } = table;
  const rule = (x: number, width: number) =>
    sheet.page.drawLine({
      start: { x: sheet.left + x, y: sheet.y },
      end: { x: sheet.left + x + width, y: sheet.y },
      thickness: RULE,
      color: writer.ink,
    });
  /** The lines of a row from `from` on, `count` of them. */
  const draw = (row: Row, from: number, count: number) => {
    const height = heightOf(table, count);
    const top = sheet.y;
    for (const { x, width, fill } of row.cells)
      if (fill !== undefined)
        sheet.page.drawRectangle({
          x: sheet.left + x,
          y: top - height,
          width,
          height,
          color: colorOf(fill),
        });
    for (const cell of row.cells) {
      // One text of all its lines: drawn one by one they would make the file many times larger.
      const text = cell.lines.slice(from, from + count).join("\n");
      if (text !== "")
        sheet.page.drawText(text, {
          x: sheet.left + cell.x + padOf(cell.width),
          y: top - PAD - size,
          size,
          lineHeight: line,
          font: writer.font,
          color: writer.ink,
        });
    }
    sheet.moveTo(top - height);
    for (const { x, width, underlined } of row.cells) if (underlined) rule(x, width);
  };

  const heading = table.header && rows.length > 1 ? rows[0]! : undefined;
  const headingHeight = heading === undefined ? 0 : heightOf(table, heading.count);
  const repeated = headingHeight <= sheet.full * REPEATED_SHARE ? heading : undefined;
  const fullRoom = sheet.full - (repeated === undefined ? 0 : headingHeight);
  /** Closes the part of the table on this page and goes on on the next one. */
  const next = (r: number) => {
    rule(0, table.width);
    sheet.newPage();
    rule(0, table.width);
    if (repeated !== undefined && r > 0) draw(repeated, 0, repeated.count);
  };

  rule(0, table.width);
  for (const [r, row] of rows.entries()) {
    const whole = heightOf(table, row.count);
    const source = r === rows.length - 1 && whole + after <= fullRoom ? after : 0;
    if (whole <= fullRoom) {
      if (sheet.y - whole - source < sheet.bottom) next(r);
      draw(row, 0, row.count);
      continue;
    }
    for (let from = 0; from < row.count;) {
      const fit = Math.floor((sheet.y - sheet.bottom - 2 * PAD) / line);
      if (fit < Math.min(FEWEST_LINES, row.count - from)) {
        next(r);
        continue;
      }
      const count = Math.min(fit, row.count - from);
      draw(row, from, count);
      from += count;
    }
  }
  rule(0, table.width);
}
