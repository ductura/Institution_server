// ED-POB-29-SRV (docs/contracts/document-schema-v5.md §2.13): a citation of several sources, with
// what stands before and after each, in every style, in Word and in ODT. Every value is invented.
import { describe, expect, it } from "vitest";

import { unzipStored } from "../../../test-support/portable-record/index.ts";
import { merlinHr } from "../../../locales/index.ts";
import {
  printedReferences,
  validateVersionedDocument,
  type CanonicalDocumentV5,
  type PrintedStyleId,
} from "../../domain/index.ts";
import { renderWorkDocx } from "./work-docx.ts";
import { renderWorkOdt } from "./work-odt.ts";

const labels = merlinHr.exportLabels;
const words = labels.citations;
const S = (n: number) => `cccccccc-cccc-4ccc-8ccc-${String(n).padStart(12, "0")}`;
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
const cite = (n: number, fields: object = {}) => ({ type: "citation", sourceId: S(n), ...fields });
const item = (n: number, fields: object = {}) => ({ sourceId: S(n), ...fields });
const t = (text: string) => ({ type: "text", text, marks: [] });

function work(...children: object[]): CanonicalDocumentV5 {
  const node = {
    type: "paragraph",
    id: "aaaaaaaa-aaaa-4aaa-8aaa-000000000001",
    children: children.flatMap((child) => [t("Tekst"), child]),
  };
  const read = validateVersionedDocument({ schemaVersion: 5, sources: SOURCES, nodes: [node] });
  if (!read.ok) throw new Error(JSON.stringify(read.errors));
  return read.doc as CanonicalDocumentV5;
}
const shown = (style: PrintedStyleId, ...children: object[]) =>
  printedReferences(work(...children), style, words).citations.map(({ text }) => text);

const several = cite(1, {
  prefix: "usp.",
  locator: "3",
  also: [
    item(2, { locator: "2", locatorKind: "chapter" }),
    item(1, { locator: "5", locatorKind: "article", suffix: "bilj. 4", suppressAuthor: true }),
  ],
});

describe("a citation of several sources in print", () => {
  it.each<[PrintedStyleId, string]>([
    ["fpzg", "(usp. Alfa, 2020: 3; Beta, 1999: pogl. 2; 2020: čl. 5, bilj. 4)"],
    ["apa", "(usp. Alfa, 2020, str. 3; Beta, 1999, pogl. 2; 2020, čl. 5, bilj. 4)"],
    ["chicago", "(usp. Alfa 2020, 3; Beta 1999, pogl. 2; 2020, čl. 5, bilj. 4)"],
    ["ieee", "[usp. 1, str. 3; 2, pogl. 2; 1, čl. 5, bilj. 4]"],
    ["vancouver", "(usp. 1, str. 3; 2, pogl. 2; 1, čl. 5, bilj. 4)"],
    [
      "fusnote",
      "usp. Alfa, Ana (2020) Knjiga 1. Zagreb: Primjer, str. 3; Beta, Ana (1999) Knjiga 2. Zagreb: Primjer, pogl. 2; Alfa, nav. dj., čl. 5, bilj. 4.",
    ],
  ])("%s", (style, expected) => {
    expect(shown(style, several)).toEqual([expected]);
  });

  it("every named source is listed, once, in the order of the style", () => {
    const { entries } = printedReferences(
      work(cite(3, { also: [item(1), item(3)] })),
      "ieee",
      words,
    );
    expect(entries.map((entry) => entry.slice(0, 12))).toEqual(["[1] A. Gama,", "[2] A. Alfa,"]);
    expect(printedReferences(work(cite(3, { also: [item(1)] })), "fpzg", words).entries).toEqual([
      "Alfa, Ana (2020) Knjiga 1. Zagreb: Primjer.",
      "Gama, Ana (2001) Knjiga 3. Zagreb: Primjer.",
    ]);
  });

  it("one source with nothing added prints as it did in v4", () => {
    for (const style of ["fpzg", "apa", "chicago", "ieee", "vancouver", "fusnote"] as const) {
      const old = [cite(1, { locator: "3" }), cite(1, { via: "Delta, 1980" }), cite(2)];
      const v4 = { ...work(...old), schemaVersion: 4 } as never;
      expect(printedReferences(work(...old), style, words)).toEqual(
        printedReferences(v4, style, words),
      );
      // A kind of a page is the locator without a kind.
      expect(shown(style, cite(1, { locator: "3", locatorKind: "page" }))).toEqual(
        shown(style, cite(1, { locator: "3" })),
      );
    }
  });

  it("what a source is cited for changes nothing that is printed", () => {
    const node = (first: object, second: object, third: object) =>
      cite(1, {
        ...first,
        prefix: "usp.",
        locator: "3",
        also: [item(2, { ...second, locator: "2" }), item(1, { ...third, suffix: "bilj. 4" })],
      });
    const plain = work(node({}, {}, {}), cite(1), cite(1));
    const said = work(
      node({ purpose: "support" }, { purpose: "dispute" }, { purpose: "data" }),
      cite(1, { purpose: "method" }),
      cite(1, { purpose: "background" }),
    );
    for (const style of ["fpzg", "apa", "chicago", "ieee", "vancouver", "fusnote"] as const) {
      expect(printedReferences(said, style, words)).toEqual(printedReferences(plain, style, words));
    }
  });

  it("a word the student already wrote before the locator is not doubled", () => {
    const own = cite(1, { locator: "čl. 5", locatorKind: "article" });
    expect(shown("fpzg", own)).toEqual(["(Alfa, 2020: čl. 5)"]);
    expect(shown("ieee", own)).toEqual(["[1, čl. 5]"]);
  });

  it("the author the text names stays out of the bracket, and only of that", () => {
    const own = cite(1, { suppressAuthor: true, locator: "3" });
    expect(shown("fpzg", own)).toEqual(["(2020: 3)"]);
    expect(shown("ieee", own)).toEqual(["[1, str. 3]"]);
    expect(shown("fusnote", own)[0]).toMatch(/^Alfa, Ana/u);
  });

  it("a cited source keeps its via, after its prefix", () => {
    const node = cite(1, { also: [item(2, { prefix: "i", via: "Delta, 1980" })] });
    expect(shown("fpzg", node)).toEqual(["(Alfa, 2020; i Delta, 1980, cit. prema Beta, 1999)"]);
  });

  it("a source that is not listed shows its mark among the others", () => {
    const missing = cite(1, { also: [item(9, { prefix: "i", locator: "4" })] });
    expect(shown("fpzg", missing)).toEqual(["(Alfa, 2020; izvor nije u popisu)"]);
    expect(shown("fusnote", missing)).toEqual([
      "Alfa, Ana (2020) Knjiga 1. Zagreb: Primjer; Izvor nije u popisu.",
    ]);
  });

  it("notes: ibid. repeats one work and never a note of several, nor one with a prefix", () => {
    const [, second, third, fourth, fifth, sixth] = shown(
      "fusnote",
      cite(1),
      cite(1, { locator: "2", locatorKind: "chapter" }),
      cite(1, { also: [item(2)] }),
      cite(1),
      cite(1, { prefix: "usp." }),
      cite(1),
    );
    expect(second).toBe("Ibid., pogl. 2.");
    expect(third).not.toContain("Ibid.");
    expect(fourth).toBe("Alfa, nav. dj.");
    expect(fifth).toMatch(/^usp\. Alfa/u);
    expect(sixth).not.toContain("Ibid.");
  });

  it.each([
    [
      "styled",
      { kind: "styled", style: "fpzg" },
      "(usp. Alfa, 2020: 3; Beta, 1999: pogl. 2; 2020: čl. 5, bilj. 4)",
    ],
    ["legacy", { kind: "legacy" }, "[usp. 1, 3; 2, pogl. 2; 1, čl. 5, bilj. 4]"],
  ] as const)("Word and ODT, %s citations", (_, citations, expected) => {
    const input = {
      body: JSON.stringify(work(several)),
      revision: 1,
      savedAt: "2026-12-01T10:00:00.000Z",
      labels,
      citations,
    };
    for (const [result, part] of [
      [renderWorkDocx(input), "word/document.xml"],
      [renderWorkOdt(input), "content.xml"],
    ] as const) {
      if (result.status !== "rendered") throw new Error(result.reason);
      const xml = Buffer.from(unzipStored(result.bytes).get(part)!).toString("utf8");
      const text = xml
        .split("<")
        .map((piece) => piece.slice(piece.indexOf(">") + 1))
        .join("");
      expect(text).toContain(expected);
      expect(text).toContain("Knjiga 1");
      expect(text).toContain("Knjiga 2");
    }
  });
});
