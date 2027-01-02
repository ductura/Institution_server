import { describe, expect, it } from "vitest";

import {
  textBlocksOf,
  validateVersionedDocument,
  type CanonicalDocumentV3,
  type DocumentSource,
  type NodeId,
  type SourceId,
} from "../document/index.ts";
import {
  formatNumericCitation,
  CitationStyleError,
  deriveBibliography,
  formatCitation,
  parseCitationStyle,
  PRINTED_STYLES,
} from "./index.ts";

// Synthetic data only. The numeric catalog entry is a test input: the real
// shape comes from the institution catalog (settings.values.get citation.style).
const numericConfig = (listMarker: string) => ({
  ...PRINTED_STYLES.fpzg,
  style: "numeric",
  numeric: { open: "[", close: "]", listMarker, pageLabel: "str. ", pageSeparator: ", " },
});

const id = (i: number) =>
  `${i.toString(16).padStart(8, "0")}-aaaa-4aaa-8aaa-aaaaaaaaaaaa` as SourceId;
const nodeId = "00000001-1111-4111-8111-111111111111" as NodeId;
const book = (i: number): DocumentSource =>
  ({
    id: id(i),
    type: "book",
    authors: [{ kind: "person", family: `Prezime${i}`, given: "Ime" }],
    year: 2020,
    title: `Izvor ${i}`,
    place: "Mjesto",
    publisher: "Nakladnik",
  }) as DocumentSource;

function doc(): CanonicalDocumentV3 {
  const result: CanonicalDocumentV3 = {
    schemaVersion: 3,
    sources: [book(1), book(2)],
    nodes: [
      {
        type: "paragraph",
        id: nodeId,
        children: [
          { type: "citation", sourceId: id(2), locator: "12-14" },
          { type: "footnote", text: "Objašnjenje." },
          { type: "citation", sourceId: id(1) },
          { type: "citation", sourceId: id(2) },
        ],
      },
    ],
  };
  expect(validateVersionedDocument(result)).toMatchObject({ ok: true });
  return result;
}

describe("numeric citation styles", () => {
  it("parses a numeric style and still parses author-date", () => {
    expect(parseCitationStyle(numericConfig("bracket")).numeric?.listMarker).toBe("bracket");
    expect(parseCitationStyle(PRINTED_STYLES.fpzg).numeric).toBeUndefined();
  });

  it("fails closed on a numeric style without its block or with a bad marker", () => {
    expect(() => parseCitationStyle({ ...PRINTED_STYLES.fpzg, style: "numeric" })).toThrow(
      CitationStyleError,
    );
    expect(() => parseCitationStyle(numericConfig("roman"))).toThrow(CitationStyleError);
  });

  it("numbers sources by first citation and formats [n] with the page range", () => {
    const style = parseCitationStyle(numericConfig("bracket"));
    const d = doc();
    const bibliography = deriveBibliography(d, style);
    expect(bibliography.entries.map((e) => [e.sourceId, e.number])).toEqual([
      [id(2), 1],
      [id(1), 2],
    ]);
    const citations = d.nodes[0]!.children.filter((c) => c.type === "citation");
    expect(citations.map((c) => formatCitation(c as never, bibliography, style))).toEqual([
      "[1, str. 12–14]",
      "[2]",
      "[1]",
    ]);
    expect(bibliography.entries[0]!.text.startsWith("[1] Prezime2, Ime (2020) ")).toBe(true);
  });

  it("counts a citation in a cell of a table in its place in the work (v5 §2.38)", () => {
    const paragraph = (n: number, source: number) => ({
      type: "paragraph",
      id: `0000000${n}-1111-4111-8111-111111111111`,
      children: [{ type: "citation", sourceId: id(source) }],
    });
    const table = {
      type: "table",
      id: nodeId,
      rows: [["Grad"]],
      header: false,
      stripes: false,
      landscape: false,
      cellCitations: [{ column: 0, row: 0, sourceId: id(3) }],
    };
    const read = validateVersionedDocument({
      schemaVersion: 5,
      sources: [book(1), book(2), book(3)],
      nodes: [paragraph(2, 2), table, paragraph(3, 1)],
    });
    if (!read.ok) throw new Error(JSON.stringify(read.errors));
    const style = parseCitationStyle(numericConfig("bracket"));
    const rendering = { style, orphanMark: "[izvor nedostaje]", viaJoiner: "prema" };
    expect(textBlocksOf(read.doc as never, rendering).map((block) => block.text)).toEqual([
      "[1]",
      "[3]",
    ]);
  });

  it("uses the dot list marker when the style says so", () => {
    const style = parseCitationStyle(numericConfig("dot"));
    expect(deriveBibliography(doc(), style).entries[1]!.text.startsWith("2. ")).toBe(true);
  });

  it("shows a whitespace-only locator as stored instead of throwing", () => {
    const style = parseCitationStyle(numericConfig("bracket"));
    expect(formatNumericCitation(1, style, " ")).toBe("[1, str.  ]");
    expect(formatNumericCitation(1, style, "str. 12")).toBe("[1, str. 12]");
  });
});
