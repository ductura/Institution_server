// Whether the rows of a table surely fit a page (TABLICA-CIJELA). Only then are they marked as whole:
// beside a row taller than a page LibreOffice, which also makes the PDF, can cut off text or leave a
// row out, also when only the heading row is marked. So the height is estimated from above, for the
// widest usual font, and a table with a row near the height of a page may have its rows divided: no
// text is lost.
import { sidesOf, type PageSetup } from "./docx.ts";
import type { ExportBlock } from "./model.ts";

type TableBlock = Extract<ExportBlock, { kind: "table" }>;

/** The widths of characters in shares of the size, not smaller than in Times New Roman or Arial. */
const NARROW = /[ijltfrI .,;:!'()|-]/u;
const WIDE = /[mwMW@%]/u;
const CAPITAL = /\p{Lu}/u;
const ORDINARY = /[\p{Ll}\d]/u;
export const shareOf = (char: string): number => {
  if (NARROW.test(char)) return 0.36;
  if (WIDE.test(char)) return 1;
  if (CAPITAL.test(char)) return 0.82;
  return ORDINARY.test(char) ? 0.6 : 1;
};
const BOLD = 1.1;
/** The space beside the text of a cell, both sides together, and the line of a font at one spacing. */
const CELL_SIDES = 240;
const FONT_LINE = 1.25;
const PARAGRAPH_AFTER = 120;
/** What the page keeps free of the estimate, for the caption and the source of a whole table. */
const AROUND = 1600;

/** Lines of a text that divides after each match of `after`; a longer piece divides anywhere. */
function linesWith(text: string, after: RegExp, room: number): number {
  let lines = 1;
  let used = 0;
  const next = (): void => {
    lines += 1;
    used = 0;
  };
  for (const piece of text.split(after)) {
    const width = [...piece.trimEnd()].reduce((all, char) => all + shareOf(char), 0);
    if (used > 0 && used + width > room) next();
    for (const char of piece) {
      // Only whole characters stand on a line, and at least one.
      if (width > room && used > 0 && used + shareOf(char) > room) next();
      used += shareOf(char);
    }
  }
  return lines;
}

/** Word and LibreOffice also divide after a hyphen and some other signs, which can leave more of a
 * line empty. */
export const linesOf = (text: string, room: number): number =>
  Math.max(linesWith(text, /(?<= )/u, room), linesWith(text, /(?<=[^\p{L}\p{N}\p{M}])/u, room));

export type TableFit = {
  /** Each row fits a page under the heading row. */
  readonly rows: boolean;
  /** The whole table fits a page with its caption and source. */
  readonly table: boolean;
};

/** `grid`: the widths of the columns in twips. */
export function tableFitOf(b: TableBlock, grid: readonly number[], page: PageSetup): TableFit {
  const size = (page.text?.halfPoints ?? 24) * 10;
  const line = size * FONT_LINE * ((page.text?.line ?? 240) / 240);
  const sides = sidesOf(page);
  const full = b.landscape
    ? page.widthTwips - sides.left - sides.right
    : page.heightTwips - sides.top - sides.bottom;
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
  const text = b.landscape
    ? page.heightTwips - sides.top - sides.bottom
    : page.widthTwips - sides.left - sides.right;
  const note = b.note === undefined ? 0 : linesOf(b.note, text / size) * line + PARAGRAPH_AFTER;
  return {
    rows: heights.every((height, r) => height + (r === 0 ? 0 : heading) <= full),
    table: heights.reduce((all, height) => all + height, 0) + merged + note + AROUND <= full,
  };
}
