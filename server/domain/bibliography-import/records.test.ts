// ED-POB-26-SRV: a file read into the records of document v5, and those records written back.
import { describe, expect, it } from "vitest";
import {
  type ExportableSource,
  type ImportFormat,
  parseBibliography,
  parseBibliographyRecords,
  serializeBibliography,
  type SourceRecordDraft,
} from "./index.ts";

const FORMATS: ImportFormat[] = ["bibtex", "ris", "csl-json"];

function records(format: ImportFormat, text: string) {
  const file = parseBibliographyRecords(format, text);
  if (!file.ok) throw new Error(file.reason);
  return { drafts: file.entries.map((entry) => entry.draft), rejected: file.rejected };
}

/** A record as the library exports it: DOI and ISBN beside it, `undated` when it has no year. */
function exported(draft: SourceRecordDraft): ExportableSource {
  return {
    record: { ...draft, id: "s_00000000000000000000" as ExportableSource["record"]["id"] },
    doi: draft.doi ?? null,
    isbn: draft.isbn ?? null,
    undated: draft.year === undefined,
  };
}

describe("parseBibliographyRecords", () => {
  it.each([
    ["bibtex", "@book{a, title={Samo naslov}}"],
    ["ris", "TY  - BOOK\nTI  - Samo naslov\nER  - \n"],
    ["csl-json", '[{"type":"book","title":"Samo naslov"}]'],
  ] as const)("keeps a %s entry with a title alone and makes nothing up", (format, text) => {
    expect(records(format, text)).toEqual({
      drafts: [{ type: "book", title: "Samo naslov" }],
      rejected: [],
    });
  });

  it.each([
    ["bibtex", "@article{a, title={Članak}, year={2020}}", { type: "article", year: 2020 }],
    ["bibtex", "@incollection{a, title={Članak}}", { type: "chapter" }],
    ["bibtex", "@online{a, title={Članak}}", { type: "web" }],
    ["ris", "TY  - ELEC\nTI  - Članak\nER  - \n", { type: "web" }],
    ["csl-json", '[{"type":"article-journal","title":"Članak"}]', { type: "article" }],
  ] as const)("leaves out what a %s entry does not say: %s", (format, text, expected) => {
    expect(records(format, text).drafts).toEqual([{ title: "Članak", ...expected }]);
  });

  it("still refuses an entry without a title, of an unknown kind or with a lost translator", () => {
    const { drafts, rejected } = records(
      "csl-json",
      JSON.stringify([
        { type: "book" },
        { type: "song", title: "Pjesma" },
        { type: "book", title: "Knjiga", translator: [{ literal: "Prevoditeljski ured" }] },
      ]),
    );
    expect(drafts).toEqual([]);
    expect(rejected.map(({ index, reason }) => [index, reason])).toEqual([
      [0, "missing_title"],
      [1, "unsupported_type"],
      [2, "invalid_record"],
    ]);
  });

  it("refuses a new field over its limit, which the old import does not read", () => {
    const text = `@book{a, title={T}, author={Horvat, Ana}, year={2020}, edition={${"x".repeat(101)}}}`;
    expect(records("bibtex", text).rejected.map(({ reason }) => reason)).toEqual([
      "invalid_record",
    ]);
    expect(parseBibliography("bibtex", text, "2026-12-26")).toMatchObject({
      ok: true,
      rejected: [],
      entries: [{ index: 0 }],
    });
  });

  it("takes the collection of a CSL chapter as its series, never as its book", () => {
    const text = '[{"type":"chapter","title":"P","collection-title":"Niz"}]';
    expect(records("csl-json", text).drafts).toEqual([
      { type: "chapter", title: "P", series: "Niz" },
    ]);
  });

  it("takes the ISSN of a RIS article for no ISBN", () => {
    const text = "TY  - JOUR\nTI  - Č\nSN  - 0032-3241\nER  - \n";
    expect(records("ris", text).drafts).toEqual([{ type: "article", title: "Č" }]);
  });
});

const COMMON = {
  title: "Uvod u {politiku} & društvo: 100 %",
  authors: [
    { kind: "person", family: "Horvat", given: "Ana" },
    { kind: "organization", name: "Zavod za statistiku" },
  ],
  year: 2019,
  pages: "12-34",
  accessed: "2026-03-07",
  doi: "10.1000/xyz123",
  isbn: "9789530000001",
  edition: "2. izd.",
  translator: [
    { kind: "person", family: "Kovač", given: "Iva" },
    { kind: "person", family: "Babić", given: "Marko" },
  ],
  series: "Politička misao",
} as const;

const DRAFTS = [
  { type: "book", ...COMMON, place: "Zagreb", publisher: "Naklada" },
  { type: "article", ...COMMON, journal: "Časopis", volume: "5", issue: "2" },
  {
    type: "chapter",
    ...COMMON,
    place: "Zagreb",
    publisher: "Naklada",
    bookTitle: "Zbornik",
    editors: [{ kind: "person", family: "Marić", given: "Petra" }],
  },
  { type: "web", ...COMMON, url: "https://example.hr/a" },
  ...(["book", "article", "chapter", "web"] as const).map((type) => ({ type, title: "Naslov" })),
] as unknown as SourceRecordDraft[];

describe("a record written and read back", () => {
  it.each(FORMATS)("stays the same in %s, complete or not", (format) => {
    const text = serializeBibliography(format, DRAFTS.map(exported));
    const { drafts, rejected } = records(format, text);
    expect(rejected).toEqual([]);
    expect(drafts).toEqual(DRAFTS);
  });

  it.each(FORMATS)("writes no field a record does not have in %s", (format) => {
    const text = serializeBibliography(format, [exported({ type: "book", title: "Naslov" })]);
    expect(text).not.toMatch(/undefined|null|author|\[\]|\bAU\b|\bPY\b|b\. ?[mn]\./u);
  });

  it("numbers the BibTeX keys of sources without an author", () => {
    const bare = exported({ type: "book", title: "Naslov" });
    const keys = [...serializeBibliography("bibtex", [bare, bare]).matchAll(/@book\{([^,]+),/gu)];
    expect(new Set(keys.map((key) => key[1])).size).toBe(2);
  });
});
