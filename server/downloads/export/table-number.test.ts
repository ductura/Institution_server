import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { COLUMN_NUMBER_FORMATS, type ColumnNumberFormat } from "../../domain/index.ts";
import { formatNumber, formattedRows } from "./table-number.ts";

const examples = JSON.parse(
  readFileSync(new URL("./table-number.examples.json", import.meta.url), "utf8"),
) as [text: string, format: ColumnNumberFormat, shown: string][];

describe("the numbers of a table column (v5 §2.38)", () => {
  it.each(examples)("%j as %j is %j", (text, format, shown) => {
    expect(COLUMN_NUMBER_FORMATS).toContain(format);
    expect(formatNumber(text, format)).toBe(shown);
  });

  it("leaves the heading row and a column without a form as typed", () => {
    const rows = [
      ["2.5", "2.5"],
      ["2.5", "2.5"],
    ];
    expect(formattedRows(rows, ["decimal2", ""], true)).toEqual([
      ["2.5", "2.5"],
      ["2,50", "2.5"],
    ]);
    expect(formattedRows(rows, ["decimal2", ""], false)[0]).toEqual(["2,50", "2.5"]);
    expect(rows[1]).toEqual(["2.5", "2.5"]);
  });
});
