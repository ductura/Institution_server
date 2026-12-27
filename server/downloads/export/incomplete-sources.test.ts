// ED-POB-26-SRV (docs/contracts/document-schema-v5.md §2.12): a source of v5 that lacks a field of
// its type is printed with the mark in every style and every file, never dropped. Values invented.
import { describe, expect, it } from "vitest";

import { unzipStored } from "../../../test-support/portable-record/index.ts";
import { merlinHr, workExportHr } from "../../../locales/index.ts";
import {
  PRINTED_STYLE_IDS,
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
const person = (family: string, given: string) => ({ kind: "person", family, given });
const SOURCES = [
  { id: S(1), type: "book", title: "Samo naslov" },
  {
    id: S(2),
    type: "article",
    title: "Bez godine",
    authors: [person("Alfa", "Ana")],
    journal: "Časopis",
    pages: "1-9",
  },
  { id: S(3), type: "chapter", title: "Bez autora", year: 2020, bookTitle: "Zbornik" },
  {
    id: S(4),
    type: "web",
    title: "Stranica",
    authors: [person("Beta", "Bruno")],
    year: 2021,
    url: "https://primjer.invalid/a",
  },
  {
    id: S(5),
    type: "book",
    title: "Potpuna",
    authors: [person("Gama", "Iva")],
    year: 1999,
    place: "Zagreb",
    publisher: "Primjer",
    // Fields no style prints yet (§2.12).
    doi: "10.1234/primjer",
    edition: "2. izd.",
  },
];
function work(cited: readonly number[], sources: readonly object[] = SOURCES): CanonicalDocumentV5 {
  const children = cited.flatMap((n) => [
    { type: "text", text: "Tekst", marks: [] },
    { type: "citation", sourceId: S(n), locator: "7" },
  ]);
  const node = { type: "paragraph", id: "aaaaaaaa-aaaa-4aaa-8aaa-000000000001", children };
  const read = validateVersionedDocument({ schemaVersion: 5, sources, nodes: [node] });
  if (!read.ok) throw new Error(JSON.stringify(read.errors));
  return read.doc as CanonicalDocumentV5;
}

const EXPECTED: Partial<Record<PrintedStyleId, { texts: string[]; entries: string[] }>> = {
  fpzg: {
    texts: [
      "(Samo naslov, [nepotpuno]: 7)",
      "(Alfa, [nepotpuno]: 7)",
      "(Bez autora, 2020: 7)",
      "(Beta, 2021: 7)",
      "(Gama, 1999: 7)",
      "(Samo naslov, [nepotpuno]: 7)",
    ],
    entries: [
      "Alfa, Ana. Bez godine. Časopis: 1–9. [nepotpuno]",
      "Beta, Bruno (2021) Stranica. https://primjer.invalid/a [nepotpuno]",
      "Bez autora (2020) U: Zbornik. [nepotpuno]",
      "Gama, Iva (1999) Potpuna. Zagreb: Primjer.",
      "Samo naslov. [nepotpuno]",
    ],
  },
  ieee: {
    texts: [1, 2, 3, 4, 5, 1].map((n) => `[${n}, str. 7]`),
    entries: [
      "[1] Samo naslov. [nepotpuno]",
      '[2] A. Alfa, "Bez godine," Časopis, pp. 1–9. [nepotpuno]',
      '[3] "Bez autora," in Zbornik, 2020. [nepotpuno]',
      '[4] B. Beta, "Stranica," 2021. [Online]. Available: https://primjer.invalid/a. [nepotpuno]',
      "[5] I. Gama, Potpuna. Zagreb: Primjer, 1999.",
    ],
  },
  fusnote: {
    texts: [
      "Samo naslov. [nepotpuno], str. 7.",
      "Alfa, Ana. Bez godine. Časopis: 1–9. [nepotpuno], str. 7.",
      "Bez autora (2020) U: Zbornik. [nepotpuno], str. 7.",
      "Beta, Bruno (2021) Stranica. https://primjer.invalid/a [nepotpuno], str. 7.",
      "Gama, Iva (1999) Potpuna. Zagreb: Primjer, str. 7.",
      "Samo naslov, nav. dj., str. 7.",
    ],
    entries: [
      "Alfa, Ana. Bez godine. Časopis: 1–9. [nepotpuno]",
      "Beta, Bruno (2021) Stranica. https://primjer.invalid/a [nepotpuno]",
      "Bez autora (2020) U: Zbornik. [nepotpuno]",
      "Gama, Iva (1999) Potpuna. Zagreb: Primjer.",
      "Samo naslov. [nepotpuno]",
    ],
  },
};

describe("an incomplete source in print", () => {
  it("has the mark the teacher's fast path shows", () => {
    expect(words.incomplete).toBe(workExportHr.incompleteSource);
  });

  it.each(PRINTED_STYLE_IDS)("%s: is cited and listed, and only it has the mark", (style) => {
    const { citations, entries } = printedReferences(work([1, 2, 3, 4, 5, 1]), style, words);
    const texts = citations.map(({ text }) => text);
    for (const text of texts) {
      expect(text).not.toContain(words.missingSource);
      expect(text).not.toMatch(/undefined|null/u);
    }
    expect(entries).toHaveLength(5);
    expect(entries.filter((entry) => entry.endsWith(words.incomplete))).toHaveLength(4);
    expect(entries.find((entry) => entry.includes("Potpuna"))).not.toContain(words.incomplete);
    if (EXPECTED[style]) expect({ texts, entries }).toEqual(EXPECTED[style]);
  });

  it("two works of one author without a year get no letter", () => {
    const one = { type: "book", authors: [person("Alfa", "Ana")] };
    const sources = [
      { ...one, id: S(1), title: "Prva" },
      { ...one, id: S(2), title: "Druga" },
    ];
    const { citations } = printedReferences(work([1, 2], sources), "fpzg", words);
    for (const { text } of citations) expect(text).toBe("(Alfa, [nepotpuno]: 7)");
  });

  it.each([
    ["styled", { kind: "styled", style: "fpzg" }, "Samo naslov. [nepotpuno]"],
    ["legacy", { kind: "legacy" }, "[1] Samo naslov [nepotpuno]"],
  ] as const)("Word and ODT, %s citations: the entry has the mark", (_, citations, entry) => {
    const input = {
      body: JSON.stringify(work([1, 5])),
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
      expect(text).toContain(entry);
      expect(text).toContain("Potpuna");
      expect(text.split(words.incomplete)).toHaveLength(citations.kind === "styled" ? 3 : 2);
    }
  });
});
