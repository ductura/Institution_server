import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { canonicalizeJcs } from "../../domain/index.ts";
import { unzipStored } from "../../../test-support/portable-record/index.ts";
import { v5ReleaseDocument } from "../../../test-support/v5-release/index.ts";
import { tableXml } from "./docx-table.ts";
import { renderWorkDocx, renderWorkOdt } from "./index.ts";

type Block = Parameters<typeof tableXml>[0];
type Setup = Parameters<typeof tableXml>[2];

const table = (extra: Partial<Block> = {}): Block => ({
  kind: "table",
  caption: "Tablica 1.",
  rows: [
    ["Grad", "Udio"],
    ["Osijek", "12,5"],
    ["Split", "7"],
  ],
  header: true,
  stripes: false,
  landscape: false,
  cellFills: [],
  merges: [],
  ...extra,
});
const xml = (block: Block) => tableXml(block, 9000, {} as Setup);
const tabs = (text: string) => [...text.matchAll(/<w:tab w:val="decimal" w:pos="(\d+)"\/>/g)];

describe("a decimal column in the Word export (ED-POB-42-SRV)", () => {
  it("puts a decimal tab on every body cell of the marked column and on nothing else", () => {
    const made = xml(table({ columnAligns: ["left", "right"], decimalColumns: [1] }));
    const found = tabs(made);
    expect(found).toHaveLength(2);
    // Two characters from the separator on, 120 twips each, inside a 4500 twips column.
    expect(found.map((m) => m[1])).toEqual(["4044", "4044"]);
    // The heading keeps the alignment of the column.
    expect(made.match(/<w:jc w:val="right"\/>/g)).toHaveLength(1);
  });

  it("writes the same bytes as before for a table without decimal columns", () => {
    const made = xml(table({ columnAligns: ["left", "right"] }));
    expect(tabs(made)).toHaveLength(0);
    expect(made.match(/<w:jc w:val="right"\/>/g)).toHaveLength(3);
  });

  it("keeps the tab inside a narrow column", () => {
    const rows = [["a"], ["1,234567890123456789"]];
    const made = xml(table({ rows, decimalColumns: [0], header: false, widthPercent: 20 }));
    for (const [, pos] of tabs(made)) expect(Number(pos)).toBeGreaterThan(0);
  });
});

describe("a decimal column from the document to the file", () => {
  const doc = v5ReleaseDocument(false);
  const node = {
    type: "table",
    id: "11111111-1111-4111-8111-0000000000d1",
    rows: table().rows,
    header: true,
    stripes: false,
    landscape: false,
    decimalColumns: [1],
  };
  const input = {
    body: canonicalizeJcs({ ...doc, nodes: [node], sources: [] }),
    revision: 1,
    savedAt: "2026-12-25T10:00:00.000Z",
    citations: { kind: "styled", style: "fpzg" },
    labels: merlinHr.exportLabels,
  } as const;
  const part = (result: ReturnType<typeof renderWorkDocx>, name: string) => {
    if (result.status !== "rendered") throw new Error("export refused");
    return Buffer.from(unzipStored(result.bytes).get(name)!).toString("utf8");
  };

  it("has the decimal tab in Word and stands at the right in ODT, which has no tab", () => {
    expect(tabs(part(renderWorkDocx(input), "word/document.xml"))).toHaveLength(2);
    expect(part(renderWorkOdt(input), "content.xml")).toContain('fo:text-align="end"');
  });

  it("leaves the heading of a decimal column aligned as the column is", () => {
    const centred = canonicalizeJcs({
      ...doc,
      nodes: [{ ...node, columnAligns: ["left", "center"] }],
      sources: [],
    });
    const word = part(renderWorkDocx({ ...input, body: centred }), "word/document.xml");
    const [grid = ""] = /<w:tbl>.*<\/w:tbl>/s.exec(word) ?? [];
    expect(grid.match(/<w:jc w:val="center"\/>/g)).toHaveLength(1);
    expect(part(renderWorkOdt({ ...input, body: centred }), "content.xml")).toContain(
      'fo:text-align="center"',
    );
  });
});
