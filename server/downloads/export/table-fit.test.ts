import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { ExportBlock } from "./model.ts";
import { A4_PAGE, textWidthOf, type PageSetup } from "./docx.ts";
import { tableXml } from "./docx-table.ts";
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

  it("keeps a table whole in Word only when each of its rows surely fits a page", () => {
    const page: PageSetup = { ...A4_PAGE, tableWhole: true };
    const kept = (tall: string) =>
      tableXml(
        table(
          [
            ["A", "B"],
            ["1", tall],
            ["", "2"],
          ],
          { merges: [{ row: 1, column: 0, rowSpan: 2, columnSpan: 1 }], source: "Izvor: DZS" },
        ),
        2600,
        page,
      )
        .match(/<w:tr>.*?<\/w:tr>/gu)
        ?.map((row) => row.includes("<w:keepNext/>"));
    expect(kept("kratko")).toEqual([true, true, true]);
    // The tall text stands beside the merged area, where LibreOffice would cut it off.
    expect(kept(text(40))).toEqual([false, false, false]);
  });

  it("counts the height the document asks for a row (v5)", () => {
    const rows = [
      ["A", "B"],
      ["1", "2"],
    ];
    expect(fit(rows, 4000, { rowHeights: [0, 500] })).toEqual({ rows: true, table: true });
    expect(fit(rows, 4000, { rowHeights: [0, 640] })).toEqual({ rows: true, table: false });
    expect(fit(rows, 4000, { rowHeights: [0, 800] })).toEqual({ rows: false, table: false });
  });

  it("knows a long table of short rows, whose rows stay whole while it is divided", () => {
    const rows = Array.from({ length: 60 }, (_, r) => [String(r), "1"]);
    expect(fit(rows, 4000)).toEqual({ rows: true, table: false });
  });
});

type Example = {
  readonly name: string;
  readonly header: boolean;
  readonly landscape: boolean;
  readonly rows: readonly (readonly [word: string, times: number, sign: string])[][];
  readonly merges?: TableBlock["merges"];
  readonly whole: readonly boolean[];
  readonly headingRepeated: boolean;
};

describe("the Word file of a table, by the examples the web checks too", () => {
  const file = readFileSync(new URL("./table-rows.examples.json", import.meta.url));
  const { examples } = JSON.parse(file.toString("utf8")) as { examples: Example[] };

  it.each(examples)("$name", ({ header, landscape, rows, merges, whole, headingRepeated }) => {
    const filled = rows.map((row) =>
      row.map(([word, times, sign]) => Array<string>(times).fill(word).join(sign)),
    );
    const width = textWidthOf(A4_PAGE, landscape);
    const xml = tableXml(
      table(filled, { header, landscape, merges: merges ?? [] }),
      width,
      A4_PAGE,
    );
    const written = xml.match(/<w:tr>.*?<\/w:tr>/gsu) ?? [];
    expect(written.map((row) => row.includes("<w:cantSplit/>"))).toEqual(whole);
    expect(written.map((row) => row.includes("<w:tblHeader/>"))).toEqual(
      whole.map((_, r) => headingRepeated && r === 0),
    );
  });

  // A change goes to both repositories: the web pins the same number.
  it("are the same file as on the web", () => {
    expect(createHash("sha256").update(file).digest("hex")).toBe(
      "866c17dfc2fd7de7d8b3371223dcd6c578341e090f35b1d9018e2fe708f41e59",
    );
  });
});
