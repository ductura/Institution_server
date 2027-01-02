// ED-FAK-02: Harvard and ISO 690. The expected lines are the ones the sheet prints for the same sources.
import { describe, expect, it } from "vitest";

import { formatBibliographyEntry, formatCitationInText } from "./format.ts";
import { PRINTED_STYLES } from "./styles.ts";
import type { IncompleteSource } from "./types.ts";

const author = { kind: "person", family: "Marić", given: "Ana" } as const;
const second = { kind: "person", family: "Radić", given: "Iva" } as const;
const book: IncompleteSource = {
  type: "book",
  authors: [author],
  year: 2003,
  title: "Atlas oglednih općina",
  place: "Zagreb",
  publisher: "Ogledna naklada",
};
const article: IncompleteSource = {
  type: "article",
  authors: [author, second],
  year: 2007,
  title: "Ogledni članak",
  journal: "Ogledni časopis",
  volume: "12",
  issue: "3",
  pages: "45-60",
};
const chapter: IncompleteSource = {
  type: "chapter",
  authors: [author],
  year: 2010,
  title: "Ogledno poglavlje",
  editors: [second],
  bookTitle: "Ogledni zbornik",
  place: "Zagreb",
  publisher: "Ogledna naklada",
  pages: "1-20",
};
const web: IncompleteSource = {
  type: "web",
  authors: [{ kind: "organization", name: "Ogledni zavod" }],
  year: 2025,
  title: "Ogledna stranica",
  url: "https://example.hr/a",
  accessed: "2026-02-01",
};

const EXPECTED = {
  harvard: [
    "Marić, Ana (2003) Atlas oglednih općina. Zagreb: Ogledna naklada.",
    "Marić, Ana i Radić, Iva (2007) Ogledni članak. Ogledni časopis 12/3: 45–60.",
    "Marić, Ana (2010) Ogledno poglavlje. U: Iva Radić (ur.) Ogledni zbornik. Zagreb: Ogledna naklada: 1–20.",
    "Ogledni zavod (2025) Ogledna stranica. https://example.hr/a (pristupljeno 1. 2. 2026.)",
  ],
  iso690: [
    "MARIĆ, Ana, 2003. Atlas oglednih općina. Zagreb: Ogledna naklada.",
    "MARIĆ, Ana i RADIĆ, Iva, 2007. Ogledni članak. Ogledni časopis. 12(3), str. 45–60.",
    "MARIĆ, Ana, 2010. Ogledno poglavlje. U: Iva RADIĆ (ur.). Ogledni zbornik. Zagreb: Ogledna naklada, str. 1–20.",
    "OGLEDNI ZAVOD, 2025. Ogledna stranica [online]. Dostupno na: https://example.hr/a [pristupljeno 1. 2. 2026.]",
  ],
} as const;

describe.each(["harvard", "iso690"] as const)("%s", (id) => {
  const style = PRINTED_STYLES[id];

  it("writes a book, an article, a chapter and a web page in the list", () => {
    expect(
      [book, article, chapter, web].map((source) => formatBibliographyEntry(source, style)),
    ).toEqual(EXPECTED[id]);
  });

  it("cites by author, year and page", () => {
    expect(formatCitationInText(book, style, "9")).toBe("(Marić, 2003, str. 9)");
    expect(formatCitationInText(article, style)).toBe("(Marić i Radić, 2007)");
  });
});

describe("iso690", () => {
  const style = PRINTED_STYLES.iso690;

  it("leaves out the parts an article does not have", () => {
    const bare: IncompleteSource = {
      type: "article",
      authors: [author],
      year: 2007,
      title: "Članak",
      journal: "Časopis",
    };
    expect(formatBibliographyEntry(bare, style)).toBe("MARIĆ, Ana, 2007. Članak. Časopis.");
    expect(formatBibliographyEntry({ ...bare, pages: "5" }, style)).toBe(
      "MARIĆ, Ana, 2007. Članak. Časopis. str. 5.",
    );
  });

  it("marks a source that lacks a field and leaves the missing part out", () => {
    const incomplete: IncompleteSource = {
      type: "book",
      authors: [author],
      title: "Atlas",
      place: "Zagreb",
    };
    expect(formatBibliographyEntry(incomplete, style, "[nepotpuno]")).toBe(
      "MARIĆ, Ana. Atlas. Zagreb. [nepotpuno]",
    );
    expect(formatBibliographyEntry({ type: "web", title: "Stranica" }, style, "[nepotpuno]")).toBe(
      "Stranica. [online]. [nepotpuno]",
    );
  });

  it("keeps the shared order of details for a type no style has a rule for", () => {
    const standard: IncompleteSource = {
      type: "standard",
      title: "Ogledna norma",
      year: 2020,
      standardNumber: "HRN 1",
      publisher: "Ogledni zavod",
    };
    expect(formatBibliographyEntry(standard, style)).toBe(
      "Ogledna norma, 2020. HRN 1, Ogledni zavod.",
    );
  });
});
