import { describe, expect, it } from "vitest";

import { tableChange, type Grid } from "./table-change.ts";

// Synthetic only: invented texts.
type Merges = Grid["merges"];
const change = (before: string[][], after: string[][], merges: [Merges, Merges] = [[], []]) =>
  tableChange({ rows: before, merges: merges[0] }, { rows: after, merges: merges[1] }, false);
const pasted = (before: string[][], after: string[][]) =>
  tableChange({ rows: before, merges: [] }, { rows: after, merges: [] }, true);
const text = (insertedCharacters: number, removesText = false) => ({
  insertedCharacters,
  removesText,
});
const merge = (row: number, column: number, rowSpan: number, columnSpan: number) => ({
  row,
  column,
  rowSpan,
  columnSpan,
});

describe("cells merged and split", () => {
  const all = [merge(0, 0, 1, 3)];

  it.each<[string, string[], string, number, boolean]>([
    ["the joining space", ["Split", "tri", ""], "Split tri", 1, false],
    ["nothing when that space was at an edge", ["Split ", "tri", ""], "Split tri", 0, false],
    ["the spaces that went from the edges", ["  Split ", " tri", ""], "Split tri", 0, true],
    ["a cell of spaces only as spaces", ["Split", "  ", ""], "Split", 0, true],
    ["nothing when one cell has text", ["", "tri", ""], "tri", 0, false],
  ])("counts %s", (_, cells, joined, inserted, removes) => {
    const one = [joined, "", ""];
    expect(change([cells], [one], [[], all])).toEqual(text(inserted, removes));
  });

  it("gives the text back when split again, and nothing when the cells stay joined", () => {
    const joined = [["Split tri", "", ""]];
    expect(change(joined, [["Split", "tri", ""]], [all, []])).toEqual(text(0, true));
    expect(change(joined, joined, [all, []])).toEqual(text(0));
  });

  it("reads the cells in their places when something else was written too", () => {
    expect(change([["ab", "cd"]], [["ab cdX", ""]], [[], [merge(0, 0, 1, 2)]])).toEqual(
      text(4, true),
    );
  });
});

describe("rows and columns in another order", () => {
  const rows = [
    ["Split", "tri"],
    ["Pula", "sedam"],
    ["Zadar", "devet"],
  ];
  const [split, pula, zadar] = rows as [string[], string[], string[]];

  it("are neither written nor removed", () => {
    expect(change(rows, [zadar, split, pula])).toEqual(text(0));
    expect(
      change(
        rows,
        rows.map(([a, b]) => [b!, a!]),
      ),
    ).toEqual(text(0));
  });

  it("count only the cell that was also written in", () => {
    expect(change(rows, [zadar, pula, ["Split!", "tri"]])).toEqual(text(1));
  });

  it("are read in their places when pasted, or when no whole line moved", () => {
    expect(pasted(rows, [zadar, pula, split])).toEqual(text(5 + 5 + 5 + 3, true));
    const crossed = [["Pula", "tri"], ["Split", "sedam"], zadar];
    expect(change(rows, crossed)).toEqual(text(4 + 5, true));
  });

  it("carry their merges, or did not move", () => {
    const wide = [["Ab", ""], ["Cd", "ef"], zadar];
    const moved = [["Cd", "ef"], ["Ab", ""], zadar];
    expect(change(wide, moved, [[merge(0, 0, 1, 2)], [merge(1, 0, 1, 2)]])).toEqual(text(0));
    expect(change(wide, moved, [[merge(0, 0, 1, 2)], [merge(0, 0, 1, 2)]])).toEqual(text(6, true));
  });
});

describe("cells read in their places", () => {
  it("when a merge is new and did not come with its rows", () => {
    // The merge puts a plain space where the no-break one was, so three cells changed in their places.
    const before = [["č😀"], ["\u00a0x"], [""], ["a b"]];
    const after = [["č😀 x"], [""], ["a b"], [""]];
    expect(change(before, after, [[], [merge(0, 0, 2, 1)]])).toEqual(text(4, true));
  });

  it("when only an empty row is found whole in another place", () => {
    expect(change([["ab"], [""]], [[""], ["abx"]])).toEqual(text(3, true));
  });

  it("when a cell covered by a new merge has text", () => {
    const before = [["Split", " x", "", "Split"]];
    const after = [["Split", "x Split", "é", ""]];
    expect(change(before, after, [[], [merge(0, 1, 1, 3)]])).toEqual(text(8, true));
  });
});

describe("rows and columns that came or went", () => {
  it("compare a cell with its place only when that cell did not move", () => {
    expect(change([["mačka"]], [["mrak"], ["mačka"]])).toEqual(text(4));
    expect(change([["ab"]], [["abc"], [""]])).toEqual(text(1));
  });

  it("tell text that went when as much or more came", () => {
    expect(change([["abc", "de"]], [["xyzw"], ["de"]])).toEqual(text(4, true));
    expect(change([["a"], ["b"]], [["a", "cdef"]])).toEqual(text(4, true));
  });

  it("know as many moved cells of one text as there were", () => {
    expect(change([["3"], ["3"]], [["3"], ["3"], ["3"]])).toEqual(text(1));
    expect(change([["3"], ["3"], [""]], [["3"]])).toEqual(text(0, true));
  });
});
