// ED-POB-153 (docs/contracts/document-schema-v5.md §2.23, §2.24): a table without vertical lines
// and the note under it, in Word and in ODT. Every value is invented.
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { unzipStored } from "../../../test-support/portable-record/index.ts";
import type { ExportBlock } from "./model.ts";
import { A4_PAGE, renderWorkDocx, renderWorkOdt, renderWorkText, type PageSetup } from "./index.ts";
import { tableXml } from "./docx-table.ts";
import { tableFitOf } from "./table-fit.ts";

type TableBlock = Extract<ExportBlock, { kind: "table" }>;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const table = (n: number, more: object = {}) => ({
  type: "table",
  id: uuid(n),
  rows: [
    ["Grad", "Udio"],
    ["Osijek", "12"],
    ["Zadar", "9"],
  ],
  header: true,
  stripes: true,
  landscape: false,
  ...more,
});
const bodyOf = (...nodes: object[]) => JSON.stringify({ schemaVersion: 5, sources: [], nodes });

function partOf(render: typeof renderWorkDocx, name: string, body: string): string {
  const result = render({
    body,
    revision: 7,
    savedAt: "2026-12-25T10:00:00.000Z",
    citations: { kind: "styled", style: "fpzg" },
    labels: merlinHr.exportLabels,
  });
  if (result.status !== "rendered") throw new Error("refused");
  return Buffer.from(unzipStored(result.bytes).get(name)!).toString("utf8");
}
const docx = (...nodes: object[]) => partOf(renderWorkDocx, "word/document.xml", bodyOf(...nodes));
const odt = (...nodes: object[]) => partOf(renderWorkOdt, "content.xml", bodyOf(...nodes));
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const bordersOf = (xml: string) =>
  [...(/<w:tblBorders>.*?<\/w:tblBorders>/u.exec(xml)?.[0] ?? "").matchAll(/<w:(\w+) w:val/gu)].map(
    ([, side]) => side,
  );

const NOTE = "* p < 0,05";
const both = { title: "Udjeli", source: "vlastita obrada", note: NOTE, lineStyle: "noVertical" };

describe("a table without the new fields", () => {
  it("is written with the bytes of the code before them", () => {
    // Computed by the export at 03484f4, before the two fields were added.
    const old = [
      table(1, { title: "Udjeli", source: "vlastita obrada", columnWidths: [60, 140] }),
      table(2, { header: false, align: "center", widthPercent: 60 }),
      table(3, { source: "izmišljeno" }),
    ];
    expect(sha256(docx(...old))).toBe(
      "ff14c6f96cb4e4b926c7999f7e2dbae7f81be1ccdb6e5a82d8feb3c8af29f854",
    );
    expect(sha256(odt(...old))).toBe(
      "7f6ee55a464e0c4312817df01afcb08acd6e3ca59af81deae884dd9ab99db06f",
    );
  });
});

describe("a table without vertical lines", () => {
  it("in Word has the lines of the rows and none beside the columns", () => {
    expect(bordersOf(docx(table(1)))).toContain("insideV");
    expect(bordersOf(docx(table(1, both)))).toEqual(["top", "bottom", "insideH"]);
  });

  it("in ODT has the lines of the rows and none beside the columns", () => {
    const sides = (xml: string) => new Set(xml.match(/fo:border-(?:left|right|top|bottom)="0/gu));
    const xml = odt(table(1, both));
    expect(sides(xml)).toEqual(new Set(['fo:border-top="0', 'fo:border-bottom="0']));
    expect(xml).not.toMatch(/fo:border="0/u);
  });

  it.each([
    ["none", []],
    ["outer", ["top", "left", "bottom", "right"]],
    ["three", ["top", "bottom"]],
  ])("draws the chosen border %s in Word and ODT", (lineStyle, sides) => {
    expect(bordersOf(docx(table(1, { lineStyle })))).toEqual(sides);
    const xml = odt(table(1, { lineStyle }));
    const drawn = new Set([...xml.matchAll(/fo:border-(\w+)="0\.5pt/gu)].map(([, side]) => side));
    expect([...drawn].sort()).toEqual([...sides].sort());
    expect(xml).not.toContain('fo:border="0.5pt');
    expect(docx(table(1, { lineStyle }))).not.toBe(docx(table(1)));
  });

  it("gives way to the three lines a faculty asks for", () => {
    const plain: TableBlock = {
      kind: "table",
      caption: "Tablica 1.",
      rows: [["A"], ["1"]],
      header: true,
      stripes: false,
      landscape: false,
      merges: [],
      cellFills: [],
    };
    const block: TableBlock = { ...plain, lineStyle: "noVertical" };
    const three: PageSetup = { ...A4_PAGE, tableLines: "three" };
    expect(tableXml(block, 9000, three)).toBe(tableXml(plain, 9000, three));
    expect(bordersOf(tableXml(block, 9000, A4_PAGE))).toEqual(["top", "bottom", "insideH"]);
    const long = { ...block, note: "izmišljenost ".repeat(70).trim() };
    const rows = Array.from({ length: 25 }, () => ["1"]);
    expect(tableFitOf({ ...block, rows }, [9000], A4_PAGE).table).toBe(true);
    expect(tableFitOf({ ...long, rows }, [9000], A4_PAGE).table).toBe(false);
  });
});

describe("the note under a table", () => {
  it.each([
    ["Word", docx],
    ["ODT", odt],
  ])("in %s stands as written after the table and before its source", (_, print) => {
    const xml = print(table(1, both));
    const at = ["Zadar", "* p &lt; 0,05", "Izvor: vlastita obrada"].map((text) => {
      expect(xml.split(text), text).toHaveLength(2);
      return xml.indexOf(text);
    });
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it("stands alone where the table has no source, with no empty paragraph after it", () => {
    const xml = docx(table(1, { note: NOTE }));
    expect(xml).toContain("* p &lt; 0,05");
    expect(xml).not.toContain("<w:p></w:p>");
  });

  it("is in the text of the work, before the source", () => {
    const files = unzipStored(
      renderWorkText(bodyOf(table(1, both)), merlinHr.exportLabels, merlinHr.savedText).bytes,
    );
    const text = Buffer.from(files.get("rad.txt")!).toString("utf8");
    expect(text.indexOf(NOTE)).toBeGreaterThan(text.indexOf("Zadar"));
    expect(text.indexOf(NOTE)).toBeLessThan(text.indexOf("vlastita obrada"));
  });
});
