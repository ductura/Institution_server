import { describe, expect, it } from "vitest";

import type { ExportBlock } from "./model.ts";
import { A4_PAGE, type PageSetup } from "./docx.ts";
import { tableFitOf } from "./table-fit.ts";

type TableBlock = Extract<ExportBlock, { kind: "table" }>;
const text = (count: number) => Array.from({ length: count }, () => "izmišljenost").join(" ");
const table = (rows: string[][], extra: Partial<TableBlock> = {}): TableBlock => ({
  kind: "table",
  caption: "Tablica 1.",
  rows,
  header: true,
  stripes: false,
  landscape: false,
  merges: [],
  cellFills: [],
  ...extra,
});
const fit = (
  rows: string[][],
  width: number,
  extra?: Partial<TableBlock>,
  page: PageSetup = A4_PAGE,
) => tableFitOf(table(rows, extra), [width, 4000], page);

describe("which tables surely fit a page (TABLICA-CIJELA)", () => {
  it("counts the lines of a narrow column, not the length of the text alone", () => {
    const rows = [
      ["A", "B"],
      [text(40), "1"],
    ];
    expect(fit(rows, 4000)).toEqual({ rows: true, table: true });
    expect(fit(rows, 1300)).toEqual({ rows: false, table: false });
  });

  it("ends a line after a hyphen and holds only whole characters on it", () => {
    const tall = Array.from({ length: 12 }, () => "visoko").join(" ");
    const hyphens = Array.from({ length: 24 }, () => "samostalno").join("-");
    expect(
      fit(
        [
          [tall, "B"],
          [hyphens, "1"],
        ],
        1296,
      ).rows,
    ).toBe(false);
    expect(
      fit(
        [
          ["A", "B"],
          ["o".repeat(60), "1"],
        ],
        380,
      ).rows,
    ).toBe(false);
  });

  it("takes the size and the spacing of the faculty", () => {
    const rows = [
      ["A", "B"],
      [text(20), "1"],
    ];
    const text15 = { font: "Arial", halfPoints: 24, line: 360 };
    expect(fit(rows, 1300).rows).toBe(true);
    expect(fit(rows, 1300, {}, { ...A4_PAGE, text: text15 }).rows).toBe(false);
  });

  it("counts a merged area in each of its rows, and the lower page laid on its side", () => {
    const rows = [
      ["A", "B"],
      [text(28), "1"],
      ["", "2"],
    ];
    const merges = [{ row: 1, column: 0, rowSpan: 2, columnSpan: 1 }];
    expect(fit(rows, 1300, { merges }).rows).toBe(false);
    expect(
      fit(
        [
          ["A", "B"],
          [text(16), "1"],
        ],
        1300,
      ).rows,
    ).toBe(true);
    expect(
      fit(
        [
          ["A", "B"],
          [text(16), "1"],
        ],
        1300,
        { landscape: true },
      ).rows,
    ).toBe(false);
  });

  it("knows a long table of short rows, whose rows stay whole while it is divided", () => {
    const rows = Array.from({ length: 60 }, (_, r) => [String(r), "1"]);
    expect(fit(rows, 4000)).toEqual({ rows: true, table: false });
  });
});
