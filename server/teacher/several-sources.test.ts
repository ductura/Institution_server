// ED-POB-29-SRV (docs/contracts/document-schema-v5.md §2.13): the citations the teacher reads on the
// fast path are the ones the exports print. Every value is invented.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { merlinHr, workExportHr } from "../../locales/index.ts";
import { parseCitationStyle, printedReferences } from "../domain/citation/index.ts";
import {
  textBlocksOf,
  validateVersionedDocument,
  type CanonicalDocumentV5,
} from "../domain/document/index.ts";

const fpzgCitation: unknown = JSON.parse(
  readFileSync(new URL("../domain/citation/fpzg/citation.json", import.meta.url), "utf8"),
);
const words = merlinHr.exportLabels.citations;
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
const shown = (node: object) =>
  printedReferences(work(node), "fpzg", words).citations.map(({ text }) => text)[0]!;

const several = cite(1, {
  prefix: "usp.",
  locator: "3",
  also: [
    item(2, { locator: "2", locatorKind: "chapter" }),
    item(1, { locator: "5", locatorKind: "article", suffix: "bilj. 4", suppressAuthor: true }),
  ],
});

describe("a citation of several sources in the teacher's reading", () => {
  it("the teacher's reading shows what is printed", () => {
    const rendering = {
      style: parseCitationStyle(fpzgCitation),
      orphanMark: words.missingSource,
      viaJoiner: workExportHr.citationViaJoiner,
      incompleteMark: workExportHr.incompleteSource,
      locatorWords: workExportHr.locatorWords,
    };
    expect(workExportHr.locatorWords).toEqual(words.locators);
    for (const node of [several, cite(1), cite(1, { also: [item(9), item(2)] })]) {
      expect(textBlocksOf(work(node), rendering)).toEqual([
        { kind: "paragraph", text: `Tekst${shown(node)}` },
      ]);
    }
  });
});
