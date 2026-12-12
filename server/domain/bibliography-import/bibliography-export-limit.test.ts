// SRV-LIT-UVOZ, review c.7641503615 (points 1 to 3) and train thread #1526: the import limit is
// derived from the widest export, so a file this server exported is never too big to import.
import { describe, expect, it } from "vitest";

import {
  MAX_DOCUMENT_SOURCES,
  MAX_SOURCE_AUTHORS,
  MAX_SOURCE_EDITORS,
  SOURCE_TEXT_FIELD_MAX,
  validateSources,
} from "../document/index.ts";

import {
  IMPORT_FORMATS,
  MAX_IMPORT_ENTRIES,
  MAX_IMPORT_TEXT_LENGTH,
  exportBibliography,
  parseBibliography,
  serializeBibliography,
  withId,
  type ExportableSource,
  type ImportFormat,
} from "./index.ts";

const TODAY = "2026-12-12";
/** The longest DOI a source keeps (normalizeDoi). */
const DOI_MAX = 300;
/**
 * The characters that make a field longest in some format: a letter, two-byte and three-byte BMP
 * letters, an astral letter (two UTF-16 units), and what BibTeX or JSON escapes.
 */
const TEXT_CHARACTERS = ["a", "ž", "€", "𝐀", '"', "\\", "&", "-", "~"] as const;
/** A DOI is printable ASCII: plain, or escaped by JSON or by BibTeX. */
const DOI_CHARACTERS = ["a", '"', "\\", "-"] as const;

/** `length` code points: letters at both ends (no field starts or ends with white space). */
const field = (character: string, length: number): string => `A${character.repeat(length - 2)}Z`;

/**
 * The widest source: a chapter (the kind with the most text: authors, editors, two titles, place,
 * publisher and pages), with as many authors and editors as a source holds and every field at its
 * longest. A web page has no editors and a URL of 2048; an article neither editors nor book title.
 */
function widest(character: string, doiCharacter: string, index: number): ExportableSource {
  const person = () => ({
    kind: "person" as const,
    family: field(character, SOURCE_TEXT_FIELD_MAX.family),
    given: field(character, SOURCE_TEXT_FIELD_MAX.given),
  });
  return {
    record: withId(
      {
        type: "chapter" as const,
        authors: Array.from({ length: MAX_SOURCE_AUTHORS }, person),
        editors: Array.from({ length: MAX_SOURCE_EDITORS }, person),
        year: 2020,
        title: field(character, SOURCE_TEXT_FIELD_MAX.title),
        bookTitle: field(character, SOURCE_TEXT_FIELD_MAX.bookTitle),
        place: field(character, SOURCE_TEXT_FIELD_MAX.place),
        publisher: field(character, SOURCE_TEXT_FIELD_MAX.publisher),
        pages: field(character, SOURCE_TEXT_FIELD_MAX.pages),
      },
      `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    ),
    doi: `10.1234/${doiCharacter.repeat(DOI_MAX - "10.1234/".length)}`,
    isbn: "9780306406157",
    undated: false,
  };
}

/** The characters that make the longest source of a format; a BibTeX tilde is taken apart. */
function worstOf(format: ImportFormat): { character: string; doiCharacter: string } {
  let best = { character: "a", doiCharacter: "a", length: -1 };
  for (const character of TEXT_CHARACTERS) {
    if (format === "bibtex" && character === "~") continue;
    for (const doiCharacter of DOI_CHARACTERS) {
      const length = serializeBibliography(format, [widest(character, doiCharacter, 0)]).length;
      if (length > best.length) best = { character, doiCharacter, length };
    }
  }
  return best;
}

describe("the widest export", () => {
  it("is made of valid sources only", () => {
    for (const character of TEXT_CHARACTERS) {
      const errors: unknown[] = [];
      validateSources([widest(character, '"', 0).record], errors as never);
      expect(errors, character).toEqual([]);
    }
    expect(MAX_IMPORT_ENTRIES).toBe(MAX_DOCUMENT_SOURCES);
  });

  it.each(IMPORT_FORMATS)(
    "%s: a full list of the widest sources fits the import limit and reads back whole",
    (format) => {
      const { character, doiCharacter } = worstOf(format);
      const sources = Array.from({ length: MAX_DOCUMENT_SOURCES }, (_, i) =>
        widest(character, doiCharacter, i),
      );
      const file = exportBibliography(format, sources);
      expect(file).not.toBeNull();
      expect(file!.length).toBeLessThanOrEqual(MAX_IMPORT_TEXT_LENGTH);
      // The limit is the widest export, not a guess far above it: CSL JSON is within 0.5 % of it.
      if (format === "csl-json")
        expect(file!.length).toBeGreaterThan(MAX_IMPORT_TEXT_LENGTH * 0.995);
      const back = parseBibliography(format, file!, TODAY);
      expect(back.ok).toBe(true);
      if (!back.ok) return;
      expect(back.rejected).toEqual([]);
      expect(back.entries).toHaveLength(MAX_DOCUMENT_SOURCES);
      const draft = back.entries[MAX_DOCUMENT_SOURCES - 1]!.entry.draft;
      const original = sources[MAX_DOCUMENT_SOURCES - 1]!.record;
      expect(draft.authors).toEqual(original.authors);
      expect(draft.type === "chapter" && draft.editors).toEqual(
        original.type === "chapter" && original.editors,
      );
      expect(draft.title).toBe(original.title);
    },
    60_000,
  );

  it("a BibTeX file of tildes is the one export that can pass the limit, and it is refused", () => {
    const tildes = widest("~", "\\", 0);
    const file = serializeBibliography("bibtex", [tildes]);
    // Each tilde is \textasciitilde{} (17 units), so a full list of such sources is far over.
    expect(file.length * MAX_DOCUMENT_SOURCES).toBeGreaterThan(MAX_IMPORT_TEXT_LENGTH);
    expect(exportBibliography("bibtex", [tildes], file.length)).toBe(file);
    expect(exportBibliography("bibtex", [tildes], file.length - 1)).toBeNull();
    // It still reads back whole when it fits.
    const back = parseBibliography("bibtex", file, TODAY);
    expect(back.ok && back.entries[0]!.entry.draft.title).toBe(tildes.record.title);
  });
});
