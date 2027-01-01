// ED-POB-51-SRV. Invented work and abbreviations only.
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { A4_PAGE, pageSetupOf, renderWorkDocx, type WorkDocxInput } from "./index.ts";
import { unzipStored } from "../../../test-support/portable-record/index.ts";
import { abbreviationList, abbreviationPage } from "./abbreviation-list.ts";

const pairs = [
  { term: "ŽIV", definition: "živi izmišljeni vod" },
  { term: "ABC", definition: "Abeceda <pokusa> & primjera" },
  { term: "CD", definition: "cijeli dokument" },
];

describe("the list of abbreviations", () => {
  it("is a table on a page of its own, in the alphabet of Croatian", () => {
    const list = abbreviationList(pairs, merlinHr.exportLabels.abbreviations)!;
    const xml = abbreviationPage(list, 9000);
    expect(xml).toContain("<w:pageBreakBefore/>");
    expect(xml).toContain("Popis kratica");
    expect(xml.match(/<w:tr>/gu)).toHaveLength(3);
    expect([...xml.matchAll(/<w:t xml:space="preserve">([A-ZŽ]{2,})</gu)].map((m) => m[1])).toEqual(
      ["ABC", "CD", "ŽIV"],
    );
    expect(xml).toContain("Abeceda &lt;pokusa&gt; &amp; primjera");
  });

  it("is absent without a pair or a title", () => {
    expect(abbreviationList([], "Popis kratica")).toBeUndefined();
    expect(abbreviationList(pairs, undefined)).toBeUndefined();
  });
});

const heading = (n: number, value: string) => ({
  type: "heading",
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  level: 1,
  children: [{ type: "text", text: value, marks: [] }],
});
const word = (nodes: unknown[], extra: Partial<WorkDocxInput> = {}) => {
  const file = renderWorkDocx({
    body: JSON.stringify({ schemaVersion: 5, sources: [], nodes }),
    revision: 3,
    savedAt: "2026-12-25T10:00:00.000Z",
    labels: merlinHr.exportLabels,
    citations: { kind: "styled", style: "fpzg" },
    ...extra,
  });
  if (file.status !== "rendered") throw new Error(file.status);
  return Buffer.from(unzipStored(file.bytes).get("word/document.xml")!).toString("utf8");
};

describe("ED-POB-51-SRV: the DOCX with abbreviations", () => {
  const paged = pageSetupOf(null, "word", 1);

  it.each([A4_PAGE, paged])("gives a page and a table, and what follows starts anew", (page) => {
    const xml = word([heading(1, "Uvod")], { abbreviations: pairs, pageSetup: page });
    expect(xml.indexOf("Popis kratica")).toBeGreaterThan(-1);
    expect(xml.indexOf("Popis kratica")).toBeLessThan(xml.lastIndexOf("Uvod"));
    expect(xml).toContain("<w:tbl>");
  });

  it("puts the table under the student's own heading, without a second title", () => {
    const nodes = [heading(1, "Uvod"), heading(2, "Popis kratica")];
    const xml = word(nodes, { abbreviations: pairs, pageSetup: paged });
    expect(xml.match(/>Popis kratica</gu)).toHaveLength(1);
    expect(xml.indexOf("<w:tbl>")).toBeGreaterThan(xml.indexOf("Popis kratica"));
  });

  it("is the same file as without the option when there is no pair", () => {
    const nodes = [heading(1, "Uvod")];
    expect(word(nodes, { abbreviations: [], pageSetup: paged })).toBe(
      word(nodes, { pageSetup: paged }),
    );
  });
});
