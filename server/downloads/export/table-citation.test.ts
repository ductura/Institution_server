// R-79 (docs/contracts/document-schema-v5.md §2.38): a citation in a cell of a table counts among
// the sources and is printed after the text of its cell, in Word and in ODT. Every value is invented.
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import {
  canonicalizeJcs,
  hasCitations,
  printedReferences,
  uncitedSourceIds,
  validateDocumentV4,
  validateDocumentV5,
  type CanonicalDocumentV5,
  type PrintedStyleId,
} from "../../domain/index.ts";
import { unzipStored } from "../../../test-support/portable-record/index.ts";
import { renderWorkDocx, renderWorkOdt } from "./index.ts";

const labels = merlinHr.exportLabels;
const words = labels.citations;
const S = (n: number) => `cccccccc-cccc-4ccc-8ccc-${String(n).padStart(12, "0")}`;
const N = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;
const book = (n: number, family: string, year: number) => ({
  id: S(n),
  type: "book",
  title: `Knjiga ${n}`,
  authors: [{ kind: "person", family, given: "Ana" }],
  year,
  place: "Zagreb",
  publisher: "Primjer",
});
const SOURCES = [book(1, "Alfa", 2020), book(2, "Beta", 1999), book(3, "Gama", 2001)];
const inCell = (row: number, column: number, n: number, fields: object = {}) => ({
  column,
  row,
  sourceId: S(n),
  ...fields,
});
const table = (fields: object) => ({
  type: "table",
  id: N(9),
  rows: [
    ["Grad", "Udio"],
    ["Izmišljeni grad", ""],
  ],
  header: true,
  stripes: false,
  landscape: false,
  ...fields,
});
const text = (n: number, source: number, fields: object = {}) => ({
  type: "paragraph",
  id: N(n),
  children: [
    { type: "text", text: "Tekst ", marks: [] },
    { type: "citation", sourceId: S(source), ...fields },
  ],
});
const raw = (...nodes: object[]) => ({ schemaVersion: 5, sources: SOURCES, nodes });
function work(...nodes: object[]): CanonicalDocumentV5 {
  const read = validateDocumentV5(raw(...nodes));
  if (!read.ok) throw new Error(JSON.stringify(read.errors));
  return read.doc;
}
const errorsOf = (cellCitations: unknown, fields: object = {}) => {
  const read = validateDocumentV5(raw(table({ ...fields, cellCitations })));
  return read.ok ? [] : read.errors.map(({ path, code }) => [path.slice(10), code]);
};
const shown = (style: PrintedStyleId, ...nodes: object[]) =>
  printedReferences(work(...nodes), style, words).citations.map((one) => one.text);
const INVALID = "TABLE_CELL_CITATIONS_INVALID";

describe("the citations of cells in the document", () => {
  it("takes one in each cell, in an empty one too, with every field of a citation", () => {
    const own = { locator: "2", locatorKind: "chapter", prefix: "usp.", purpose: "data" };
    const cellCitations = [
      inCell(0, 0, 1, own),
      inCell(1, 1, 2, { also: [{ sourceId: S(3) }], suffix: "bilj. 4", suppressAuthor: true }),
    ];
    const read = work(table({ cellCitations }));
    expect(read.nodes[0]).toMatchObject({ cellCitations });
    expect(canonicalizeJcs(read as never)).toBe(
      canonicalizeJcs(raw(table({ cellCitations })) as never),
    );
  });

  it.each<[string, unknown, string]>([
    ["an empty list", [], ".cellCitations"],
    ["null", null, ".cellCitations"],
    ["a row outside the table", [inCell(2, 0, 1)], ".cellCitations[0]"],
    ["a column outside the table", [inCell(0, 2, 1)], ".cellCitations[0]"],
    ["the same cell twice", [inCell(0, 0, 1), inCell(0, 0, 2)], ".cellCitations[1]"],
    ["cells out of order", [inCell(1, 0, 1), inCell(0, 0, 2)], ".cellCitations[1]"],
  ])("refuses %s", (_, cellCitations, path) => {
    expect(errorsOf(cellCitations)).toEqual([[path, INVALID]]);
  });

  it("judges the citation itself by the rules of one in the text", () => {
    expect(errorsOf([{ ...inCell(0, 0, 1), sourceId: "x" }])).toEqual([
      [".cellCitations[0].sourceId", "CITATION_SOURCE_ID_INVALID"],
    ]);
    expect(errorsOf([inCell(0, 0, 1, { locator: "" })])).toEqual([
      [".cellCitations[0].locator", "CITATION_LOCATOR_INVALID"],
    ]);
    expect(errorsOf([inCell(0, 0, 1, { also: [] })])).toEqual([
      [".cellCitations[0].also", "CITATION_ALSO_INVALID"],
    ]);
    for (const field of ["type", "rq", "text"])
      expect(errorsOf([inCell(0, 0, 1, { [field]: "citation" })])).toEqual([
        [`.cellCitations[0].${field}`, "UNKNOWN_FIELD"],
      ]);
  });

  it("refuses a cell that a merge covers and takes the one it starts in", () => {
    const merges = [{ column: 0, columnSpan: 2, row: 1, rowSpan: 1 }];
    expect(errorsOf([inCell(1, 1, 1)], { merges })).toEqual([[".cellCitations[0]", INVALID]]);
    expect(errorsOf([inCell(1, 0, 1)], { merges })).toEqual([]);
  });

  it("is unknown before v5", () => {
    const read = validateDocumentV4({
      ...raw(table({ cellCitations: [inCell(0, 0, 1)] })),
      schemaVersion: 4,
    });
    expect(read.ok ? [] : read.errors).toEqual([
      { path: "$.nodes[0].cellCitations", code: "UNKNOWN_FIELD" },
    ]);
  });
});

describe("the citations of cells among the sources", () => {
  const cited = table({ cellCitations: [inCell(1, 0, 3, { also: [{ sourceId: S(2) }] })] });

  it("a source cited only in a cell is cited and listed", () => {
    expect(hasCitations(work(cited))).toBe(true);
    expect(hasCitations(work(table({})))).toBe(false);
    expect([...uncitedSourceIds(work(cited))]).toEqual([S(1)]);
    expect(printedReferences(work(cited), "fpzg", words).entries).toEqual([
      "Beta, Ana (1999) Knjiga 2. Zagreb: Primjer.",
      "Gama, Ana (2001) Knjiga 3. Zagreb: Primjer.",
    ]);
  });

  it("the numbers of a numeric style follow the order of the work, the table in its place", () => {
    const nodes = [text(1, 2), table({ cellCitations: [inCell(1, 1, 3)] }), text(2, 1)];
    expect(shown("ieee", ...nodes)).toEqual(["[1]", "[2]", "[3]"]);
  });

  it("with footnotes it stands whole in the cell and changes no note around it", () => {
    const around = [text(1, 1), text(2, 1, { locator: "3" })] as const;
    const cell = table({ cellCitations: [inCell(1, 1, 1, { locator: "7" })] });
    const notes = (...nodes: object[]) =>
      printedReferences(work(...nodes), "fusnote", words).citations;
    const [first, own, last] = notes(around[0], cell, around[1]);
    expect(own).toEqual({
      text: "(Alfa, Ana (2020) Knjiga 1. Zagreb: Primjer, str. 7)",
      footnote: false,
    });
    expect([first, last]).toEqual(notes(...around));
  });

  it("a missing source keeps its place with the mark", () => {
    const gone = table({ cellCitations: [inCell(0, 0, 8)] });
    expect(shown("fpzg", gone)).toEqual(shown("fpzg", text(1, 8)));
    expect(shown("fusnote", gone)[0]).toMatch(/^\(.+\)$/u);
  });
});

describe("the citations of cells in the exports", () => {
  const nodes = [
    text(1, 2),
    table({ cellCitations: [inCell(1, 0, 1), inCell(1, 1, 3, { locator: "12" })] }),
    text(2, 2),
  ];
  const xmlOf = (style: PrintedStyleId, ...own: object[]) => {
    const input = {
      body: canonicalizeJcs(raw(...own) as never),
      revision: 1,
      savedAt: "2026-12-25T10:00:00.000Z",
      citations: { kind: "styled", style },
      labels,
    } as const;
    return (
      [
        [renderWorkDocx, "word/document.xml"],
        [renderWorkOdt, "content.xml"],
      ] as const
    ).map(([render, name]) => {
      const result = render(input);
      if (result.status !== "rendered") throw new Error("export refused");
      return Buffer.from(unzipStored(result.bytes).get(name)!)
        .toString("utf8")
        .replaceAll(/<[^>]+>/gu, "|")
        .replaceAll(/\|+/gu, "|");
    });
  };

  it("Word and ODT print it after the text of the cell, alone in an empty one", () => {
    for (const xml of xmlOf("fpzg", ...nodes)) {
      expect(xml).toContain("|Izmišljeni grad (Alfa, 2020)|(Gama, 2001: 12)|");
      expect(xml.match(/\(Beta, 1999\)/gu)).toHaveLength(2);
      expect(xml).toContain("Alfa, Ana (2020)");
    }
  });

  it("the citations after the table keep their own text", () => {
    for (const xml of xmlOf("ieee", ...nodes)) {
      expect(xml).toContain("|Izmišljeni grad [2]|[3, str. 12]|");
      expect(xml.match(/Tekst \|?\[1\]/gu)).toHaveLength(2);
    }
  });
});
