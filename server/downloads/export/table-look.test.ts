// The look of a table of document v5 (contract v5 §2.8 to §2.11) in Word and ODT; the PDF is made
// from the Word file. Every text is invented.
import { expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { validateVersionedDocument } from "../../domain/index.ts";

import { A4_PAGE, renderWorkDocx, renderWorkOdt } from "./index.ts";

const ROWS = [
  ["Mjesec", "Iznos"],
  ["Siječanj", "120"],
  ["Veljača", "95"],
];
const TEXT_WIDTH = A4_PAGE.widthTwips - 2 * A4_PAGE.marginTwips;

/** Both files of a work with one table; the document is a valid one, so no field is made up here. */
function filesOf(look: object, landscape = false) {
  const document = {
    schemaVersion: 5,
    sources: [],
    nodes: [
      {
        type: "table",
        id: "00000000-0000-4000-8000-000000000001",
        rows: ROWS,
        header: true,
        stripes: false,
        landscape,
        ...look,
      },
    ],
  };
  expect(validateVersionedDocument(document)).toMatchObject({ ok: true });
  const input = {
    body: JSON.stringify(document),
    revision: 1,
    savedAt: "2026-12-20T21:14:00.000Z",
    labels: merlinHr.exportLabels,
    pageSetup: A4_PAGE,
    citations: { kind: "styled", style: "apa" } as const,
  };
  const text = (file: { status: string; bytes?: Uint8Array }) => {
    if (file.bytes === undefined) throw new Error(file.status);
    return Buffer.from(file.bytes).toString("utf8");
  };
  return { word: text(renderWorkDocx(input)), odt: text(renderWorkOdt(input)) };
}
const all = (xml: string, pattern: RegExp) => Array.from(xml.matchAll(pattern), (m) => m[1]);
const sum = (values: readonly (string | undefined)[]) =>
  values.reduce((total, value) => total + Number(value), 0);
/** The table style, and the style each row or cell paragraph of the ODT names, in order. */
const styleOf = (odt: string, name: string) =>
  new RegExp(`<style:style style:name="${name}"[^>]*>(.*?)</style:style>`, "u").exec(odt)?.[1];

it.each([20, 60, 99])("writes a table %i percent as wide as the text", (widthPercent) => {
  const { word, odt } = filesOf({ widthPercent });
  const twips = (TEXT_WIDTH * widthPercent) / 100;
  expect(Math.abs(sum(all(word, /<w:gridCol w:w="(\d+)"/gu)) - twips)).toBeLessThanOrEqual(2);
  expect(all(word, /<w:tcW w:w="(\d+)"/gu)).toHaveLength(6);
  const inches = Number(all(odt, /<style:table-properties style:width="([\d.]+)in"/gu)[0]);
  expect(Math.abs(inches * 1440 - twips)).toBeLessThanOrEqual(3);
});

it("shares the width of the table, not of the text, between the columns", () => {
  const { word } = filesOf({ widthPercent: 50, columnWidths: [50, 150] });
  const [first, second] = all(word, /<w:gridCol w:w="(\d+)"/gu).map(Number);
  expect(first! + second!).toBe(Math.round(TEXT_WIDTH / 2));
  expect(second! / first!).toBeCloseTo(3, 1);
});

it("takes the share of the wider text on a landscape page", () => {
  const width = (landscape: boolean) =>
    sum(all(filesOf({ widthPercent: 50 }, landscape).word, /<w:gridCol w:w="(\d+)"/gu));
  expect(width(true)).toBeGreaterThan(width(false) * 1.4);
});

it.each(["center", "right"])("stands at the %s", (align) => {
  const { word, odt } = filesOf({ widthPercent: 60, align });
  // The schema of Word wants the place right after the width.
  expect(word).toMatch(new RegExp(`<w:tblW [^>]*/><w:jc w:val="${align}"/><w:tblBorders>`, "u"));
  expect(all(odt, /<style:table-properties [^>]*table:align="(\w+)"/gu)).toEqual([align]);
});

it("gives a row its least height, and none to a row with 0", () => {
  const { word, odt } = filesOf({ rowHeights: [30, 0, 400] });
  const rows = all(word, /<w:tr>(.*?)<\/w:tr>/gu);
  expect(rows[0]).toMatch(
    /^<w:trPr><w:trHeight w:val="600" w:hRule="atLeast"\/><w:tblHeader\/><\/w:trPr>/u,
  );
  expect(rows[1]).toMatch(/^<w:tc>/u);
  expect(rows[2]).toMatch(/^<w:trPr><w:trHeight w:val="8000" w:hRule="atLeast"\/><\/w:trPr>/u);
  const heights = all(odt, /<table:table-row([^>]*)>/gu).map((attributes) => {
    const name = /style-name="(\w+)"/u.exec(attributes!)?.[1];
    return name && /min-row-height="(\d+)pt"/u.exec(styleOf(odt, name)!)?.[1];
  });
  expect(heights).toEqual(["30", undefined, "400"]);
});

/** The alignment of every written cell, in order. */
const aligns = ({ word, odt }: { word: string; odt: string }) => ({
  word: all(word, /<w:tc>(.*?)<\/w:tc>/gu).map(
    (cell) => /<w:jc w:val="(\w+)"/u.exec(cell!)?.[1] ?? "left",
  ),
  odt: all(odt, /<table:table-cell [^>]*><text:p([^>]*)>/gu).map((attributes) => {
    const name = /style-name="(\w+)"/u.exec(attributes!)?.[1];
    return (name && /fo:text-align="(\w+)"/u.exec(styleOf(odt, name) ?? "")?.[1]) ?? "left";
  }),
});

it("aligns every cell of a column, the heading too", () => {
  const found = aligns(filesOf({ columnAligns: ["center", "right"] }));
  expect(found.word).toEqual(["center", "right", "center", "right", "center", "right"]);
  expect(found.odt).toEqual(["center", "end", "center", "end", "center", "end"]);
});

it("aligns a merged cell as its first column", () => {
  const found = aligns(
    filesOf({
      rows: [ROWS[0], ["Siječanj", ""], ROWS[2]],
      columnAligns: ["left", "right"],
      merges: [{ row: 1, column: 0, rowSpan: 1, columnSpan: 2 }],
    }),
  );
  expect(found.word).toEqual(["left", "right", "left", "left", "right"]);
  expect(found.odt).toEqual(["left", "end", "left", "left", "end"]);
});

it("adds nothing to a table without a look", () => {
  const { word, odt } = filesOf({});
  expect(word).not.toMatch(/<w:tcW|<w:trHeight|<w:tblPr>(?:(?!<\/w:tblPr>).)*<w:jc/u);
  expect(odt).not.toMatch(/table-row-properties|table:table-row table:style-name/u);
});
