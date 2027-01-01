// Whether the rows of a table surely fit a page (TABLICA-CIJELA). Only then are they marked as whole:
// beside a row taller than a page LibreOffice, which also makes the PDF, can cut off text or leave a
// row out, also when only the heading row is marked. So the height is estimated from above, for the
// widest usual font, and a table with a row near the height of a page may have its rows divided: no
// text is lost.
import { sidesOf, type PageSetup } from "./docx.ts";
import type { ExportBlock } from "./model.ts";
import { FONT_LINE, linesOf } from "./text-lines.ts";

type TableBlock = Extract<ExportBlock, { kind: "table" }>;

const BOLD = 1.1;
/** The space beside the text of a cell, both sides together. */
const CELL_SIDES = 240;
const PARAGRAPH_AFTER = 120;
/** What the page keeps free of the estimate, for the caption and the source of a whole table. */
const AROUND = 1600;

export type TableFit = {
  /** Each row fits a page under the heading row. */
  readonly rows: boolean;
  /** The whole table fits a page with its caption and source. */
  readonly table: boolean;
};

/** What the text has on one page, in twips. */
export type Sheet = { readonly width: number; readonly height: number };
export function sheetOf(page: PageSetup, landscape: boolean): Sheet {
  const sides = sidesOf(page);
  const upright = page.widthTwips - sides.left - sides.right;
  const long = page.heightTwips - sides.top - sides.bottom;
  return landscape ? { width: long, height: upright } : { width: upright, height: long };
}

/** `grid`: the widths of the columns in twips. `sheet`: the page the table stands on; without it the
 * page turns only for the table itself. */
export function tableFitOf(
  b: TableBlock,
  grid: readonly number[],
  page: PageSetup,
  sheet: Sheet = sheetOf(page, b.landscape),
): TableFit {
  const size = (page.text?.halfPoints ?? 24) * 10;
  const line = size * FONT_LINE * ((page.text?.line ?? 240) / 240);
  const full = sheet.height;
  const merges = new Map(b.merges.map((m) => [`${m.row},${m.column}`, m]));
  // The document (v5) may ask for a taller row than its text needs, in points.
  const heights = b.rows.map((_row, r) => (b.rowHeights?.[r] ?? 0) * 20);
  let merged = 0;
  for (const [r, row] of b.rows.entries())
    for (const [c, text] of row.entries()) {
      const { rowSpan = 1, columnSpan = 1 } = merges.get(`${r},${c}`) ?? {};
      const width = grid.slice(c, c + columnSpan).reduce((all, one) => all + one, 0);
      const em = size * (b.header && r === 0 ? BOLD : 1);
      const room = Math.max(1, (width - CELL_SIDES) / em);
      const height = linesOf(text, room) * line + PARAGRAPH_AFTER;
      if (rowSpan > 1) merged += height;
      // Any row of a merged area may have to grow for its text.
      for (let at = r; at < r + rowSpan; at += 1) heights[at] = Math.max(heights[at]!, height);
    }
  const heading = b.header ? heights[0]! : 0;
  // The caption and the source stand in `AROUND`; a note (v5) may be longer than both.
  const note =
    b.note === undefined ? 0 : linesOf(b.note, sheet.width / size) * line + PARAGRAPH_AFTER;
  return {
    rows: heights.every((height, r) => height + (r === 0 ? 0 : heading) <= full),
    table: heights.reduce((all, height) => all + height, 0) + merged + note + AROUND <= full,
  };
}
