// Where the text of a cell stands (docs/contracts/document-schema-v5.md §2.11, §2.14, §2.15), in
// Word and in ODT. Every value is invented.
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { unzipStored } from "../../../test-support/portable-record/index.ts";
import { renderWorkDocx, renderWorkOdt } from "./index.ts";

const table = (more: object) => ({
  type: "table",
  id: "00000000-0000-4000-8000-000000000001",
  rows: [
    ["Grad", "Udio"],
    ["Osijek", "12"],
    ["Zadar", "9"],
  ],
  header: true,
  stripes: false,
  landscape: false,
  ...more,
});

function partOf(render: typeof renderWorkDocx, name: string, more: object): string {
  const result = render({
    body: JSON.stringify({ schemaVersion: 5, sources: [], nodes: [table(more)] }),
    revision: 7,
    savedAt: "2026-12-25T10:00:00.000Z",
    citations: { kind: "styled", style: "fpzg" },
    labels: merlinHr.exportLabels,
  });
  if (result.status !== "rendered") throw new Error("refused");
  return Buffer.from(unzipStored(result.bytes).get(name)!).toString("utf8");
}

/** Text, horizontal and vertical place of every written cell; "-" where nothing is written. */
const wordCells = (more: object) =>
  [...partOf(renderWorkDocx, "word/document.xml", more).matchAll(/<w:tc>.*?<\/w:tc>/gu)].map(
    ([cell]) =>
      [/<w:t [^>]*>([^<]*)</u, /<w:jc w:val="(\w+)"/u, /<w:vAlign w:val="(\w+)"/u]
        .map((part) => part.exec(cell)?.[1] || "-")
        .join(" "),
  );
const odtCells = (more: object) => {
  const xml = partOf(renderWorkOdt, "content.xml", more);
  const styleOf = (name: string | undefined) =>
    new RegExp(`<style:style style:name="${name}".*?</style:style>`, "u").exec(xml)?.[0] ?? "";
  return [...xml.matchAll(/<table:table-cell .*?<\/table:table-cell>/gu)].map(([cell]) =>
    [
      cell.replace(/<[^>]*>/gu, "") || "-",
      /fo:text-align="(\w+)"/u.exec(
        styleOf(/<text:p text:style-name="([^"]+)"/u.exec(cell)?.[1]),
      )?.[1] ?? "-",
      /style:vertical-align="(\w+)"/u.exec(
        styleOf(/table:style-name="([^"]+)"/u.exec(cell)?.[1]),
      )?.[1] ?? "-",
    ].join(" "),
  );
};

describe("the place of the text in the cells of an exported table", () => {
  it("is not written where the document says nothing", () => {
    const plain = ["Grad - -", "Udio - -", "Osijek - -", "12 - -", "Zadar - -", "9 - -"];
    expect(wordCells({})).toEqual(plain);
    expect(odtCells({})).toEqual(plain);
  });

  it("follows the cell first, then its column or the table", () => {
    const look = {
      columnAligns: ["left", "right"],
      verticalAlign: "center",
      cellAligns: [
        { row: 0, column: 1, horizontal: "center" },
        { row: 1, column: 0, vertical: "bottom" },
        { row: 1, column: 1, horizontal: "left", vertical: "top" },
      ],
    };
    expect(wordCells(look)).toEqual([
      "Grad - center",
      "Udio center center",
      "Osijek - bottom",
      "12 - -",
      "Zadar - center",
      "9 right center",
    ]);
    const odt = odtCells(look);
    expect(odt.map((cell) => cell.replace("middle", "center").replace("end", "right"))).toEqual(
      wordCells(look),
    );
  });

  it("holds for a whole merged area", () => {
    const look = {
      rows: [
        ["Grad", "Udio"],
        ["Osijek", "12"],
        ["", "9"],
      ],
      merges: [{ row: 1, column: 0, rowSpan: 2, columnSpan: 1 }],
      cellAligns: [{ row: 1, column: 0, horizontal: "center", vertical: "center" }],
    };
    expect(wordCells(look)).toEqual([
      "Grad - -",
      "Udio - -",
      "Osijek center center",
      "12 - -",
      "- center center",
      "9 - -",
    ]);
    expect(odtCells(look)).toContain("Osijek center middle");
  });

  it("writes the vertical place in Word after the fill, as the schema asks", () => {
    const xml = partOf(renderWorkDocx, "word/document.xml", {
      headerFill: "#dddddd",
      verticalAlign: "bottom",
    });
    expect(xml).toContain('w:fill="dddddd"/><w:vAlign w:val="bottom"/></w:tcPr>');
  });
});
