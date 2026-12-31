import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { canonicalizeJcs, validateDocumentV5 } from "../../domain/index.ts";
import { unzipStored } from "../../../test-support/portable-record/index.ts";
import { v5ReleaseDocument } from "../../../test-support/v5-release/index.ts";
import { renderWorkDocx, renderWorkOdt } from "./index.ts";

const doc = v5ReleaseDocument(false);
const node = {
  type: "table",
  id: "11111111-1111-4111-8111-0000000000d1",
  rows: [["12"], ["30"], ["42"]],
  header: false,
  stripes: false,
  landscape: false,
};
const withTable = (extra: object) => ({ ...doc, nodes: [{ ...node, ...extra }], sources: [] });
const formula = { column: 0, formula: "=SUM(A1:A2)", row: 2 };
const codes = (cellFormulas: unknown, extra: object = {}) => {
  const result = validateDocumentV5(withTable({ ...extra, cellFormulas }));
  return result.ok ? [] : result.errors.map((e) => e.code);
};

describe("a formula in a table cell (ED-POB-139-SRV)", () => {
  it("accepts a formula of the sheet language", () => {
    expect(codes([formula])).toEqual([]);
  });

  it.each([
    ["a lone surrogate", "\ud800"],
    ["NUL", "\u0000"],
    ["a bidi override", "\u202e"],
    ["a new line", "\n"],
  ])("refuses %s in a formula, as in a cell", (_name, character) => {
    expect(codes([{ ...formula, formula: `="a${character}b"` }])).toEqual([
      "TABLE_CELL_FORMULAS_INVALID",
    ]);
  });

  it.each([
    ["no leading =", [{ ...formula, formula: "SUM(A1:A2)" }]],
    ["broken syntax", [{ ...formula, formula: "=SUM(A1:" }]],
    ["a number for a formula", [{ ...formula, formula: 1 }]],
    ["a row outside the table", [{ ...formula, row: 3 }]],
    ["the same cell twice", [formula, formula]],
    ["an empty list", []],
    ["null", null],
  ])("refuses %s", (_, cellFormulas) => {
    expect(codes(cellFormulas)).toContain("TABLE_CELL_FORMULAS_INVALID");
  });

  it("refuses a formula in a cell that a merge covers", () => {
    const merges = [{ column: 0, columnSpan: 1, row: 1, rowSpan: 2 }];
    const rows = [["12"], ["30"], [""]];
    expect(codes([formula], { merges, rows })).toContain("TABLE_CELL_FORMULAS_INVALID");
  });

  it("prints the computed number and not the formula in Word and ODT", () => {
    const input = {
      body: canonicalizeJcs(withTable({ cellFormulas: [formula] })),
      revision: 1,
      savedAt: "2026-12-25T10:00:00.000Z",
      citations: { kind: "styled", style: "fpzg" },
      labels: merlinHr.exportLabels,
    } as const;
    for (const [render, name] of [
      [renderWorkDocx, "word/document.xml"],
      [renderWorkOdt, "content.xml"],
    ] as const) {
      const result = render(input);
      if (result.status !== "rendered") throw new Error("export refused");
      const xml = Buffer.from(unzipStored(result.bytes).get(name)!).toString("utf8");
      expect(xml).toContain("42");
      expect(xml).not.toContain("SUM(");
    }
  });
});
