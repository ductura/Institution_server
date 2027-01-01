// ED-FAK-04-SRV: the source types only document v5 has, written to a file of a reference manager.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ADDED_SOURCE_TYPES,
  SOURCE_COMMON_OPTIONAL_V5,
  validateSources,
  type DocumentSourceV5,
} from "../document/index.ts";
import { ADDED_TYPE_FORMS } from "./added-types.ts";
import { IMPORT_FORMATS, parseBibliographyRecords, serializeBibliography } from "./index.ts";

const person = (family: string, given: string) => ({ kind: "person", family, given });
const ID = "00000000-0000-4000-8000-00000000c0a1";

/** A full record of each type: every value is different, so each can be found in the file. */
const OWN: Record<(typeof ADDED_SOURCE_TYPES)[number], object> = {
  thesis: { institution: "Fakultet A", thesisKind: "doctoral", place: "Lipovac" },
  legislation: {
    gazette: "Službeni list",
    gazetteIssue: "12/24",
    celex: "32016R0679",
    eli: "http://data.example.eu/eli/reg/2016/679/oj",
  },
  caseLaw: {
    court: "Sud A",
    caseNumber: "P-1/2024",
    decisionDate: "2024-02-09",
    ecli: "ECLI:HR:VS:2024:1",
  },
  archival: { archive: "Arhiv A", collection: "Fond 7", signature: "HR-7-15" },
  standard: { standardNumber: "HRN 690", publisher: "Zavod A" },
  patent: { patentNumber: "HR20240001", office: "Ured A" },
  dataset: { repository: "Repozitorij A", version: "v3" },
  software: { publisher: "Naklada A", version: "4.2" },
  interview: { interviewer: [person("Marić", "Petra")], interviewDate: "2024-05-17" },
  artwork: { medium: "ulje na platnu", holder: "Galerija A" },
  audiovisual: { medium: "film", publisher: "Naklada B", duration: "95 min" },
};
const COMMON = {
  title: "Naslov {A} & B",
  authors: [person("Horvat", "Ana")],
  year: 2023,
  url: "https://example.hr/a_b",
  accessed: "2026-03-07",
  pages: "12-34",
  edition: "2. izd.",
  series: "Niz A",
  translator: [person("Kovač", "Iva")],
};
const record = (type: string, fields: object) =>
  ({ id: ID, type, ...fields }) as unknown as DocumentSourceV5;
const full = (type: (typeof ADDED_SOURCE_TYPES)[number]) =>
  record(type, { ...COMMON, ...OWN[type] });
const write = (format: (typeof IMPORT_FORMATS)[number], ...records: DocumentSourceV5[]) =>
  serializeBibliography(
    format,
    records.map((one) => ({
      record: one,
      doi: one.doi ?? null,
      isbn: one.isbn ?? null,
      undated: one.year === undefined,
    })),
  );

describe("the added source types in an exported file", () => {
  it.each(ADDED_SOURCE_TYPES)("%s: the table has a place for every field of the type", (type) => {
    const errors: never[] = [];
    validateSources([full(type)], errors, 5);
    expect(errors).toEqual([]);
    const own = Object.keys(OWN[type]);
    expect(ADDED_TYPE_FORMS[type].slots.map(({ field }) => field).sort()).toEqual(own.sort());
    // No other field is allowed, so a field added to the type later fails here.
    const common = ["id", "type", "title", "authors", "year", "url", ...SOURCE_COMMON_OPTIONAL_V5];
    const every = new Set([
      ...common,
      ...ADDED_SOURCE_TYPES.flatMap((other) => Object.keys(OWN[other])),
      ...["journal", "volume", "issue", "editors", "bookTitle"],
    ]);
    for (const field of every) {
      if (common.includes(field) || own.includes(field)) continue;
      const refused: { code: string }[] = [];
      validateSources([{ ...full(type), [field]: "x" }], refused as never, 5);
      expect(
        refused.map(({ code }) => code),
        field,
      ).toEqual(["UNKNOWN_FIELD"]);
    }
  });

  it.each(ADDED_SOURCE_TYPES)("%s: no value is lost in any format", (type) => {
    for (const format of IMPORT_FORMATS) {
      const text = write(format, full(type));
      for (const [field, value] of Object.entries(OWN[type])) {
        const expected = Array.isArray(value)
          ? "Marić"
          : !field.endsWith("Date")
            ? (value as string)
            : format === "bibtex"
              ? (value as string)
              : format === "ris"
                ? (value as string).replace(/-/gu, "/")
                : JSON.stringify((value as string).split("-").map(Number));
        const seen = format === "csl-json" ? JSON.stringify(JSON.parse(text)) : text;
        expect(seen, `${format} ${field}`).toContain(expected);
      }
      for (const value of ["Horvat", "2023", "2. izd.", "Niz A", "Kovač", "https://example.hr/a_b"])
        expect(text, format).toContain(value);
    }
  });

  it.each(ADDED_SOURCE_TYPES)("%s: a title alone is written with nothing made up", (type) => {
    const only = record(type, { title: "Naslov" });
    for (const format of IMPORT_FORMATS)
      expect(write(format, only)).not.toMatch(/undefined|null|author|\bAU\b|\bPY\b|b\. ?[mn]\./u);
  });

  it("no two types are written the same way, so each can be told apart", () => {
    for (const format of ["bibtex", "ris", "csl"] as const) {
      const marks = ADDED_SOURCE_TYPES.map((type) => {
        const form = ADDED_TYPE_FORMS[type];
        return `${form[format]}${form.named.includes(format) ? `:${type}` : ""}`;
      });
      expect(new Set(marks).size).toBe(marks.length);
    }
  });

  it("writes case law in full", () => {
    const one = record("caseLaw", { title: "Presuda", year: 2023, ...OWN.caseLaw });
    expect(write("bibtex", one)).toBe(
      [
        "@jurisdiction{source2023,",
        "  title = {{Presuda}},",
        "  year = {2023},",
        "  institution = {Sud A},",
        "  number = {P-1/2024},",
        "  date = {2024-02-09},",
        "  ecli = {ECLI:HR:VS:2024:1}",
        "}\n",
      ].join("\n"),
    );
    expect(write("ris", one)).toBe(
      [
        "TY  - CASE",
        "TI  - Presuda",
        "PY  - 2023",
        "PB  - Sud A",
        "M1  - P-1/2024",
        "DA  - 2024/02/09",
        "N1  - ecli: ECLI:HR:VS:2024:1",
        "ER  -\n",
      ].join("\n"),
    );
    expect(JSON.parse(write("csl-json", one))).toEqual([
      {
        id: ID,
        type: "legal_case",
        title: "Presuda",
        authority: "Sud A",
        number: "P-1/2024",
        issued: { "date-parts": [[2024, 2, 9]] },
        note: "year: 2023\necli: ECLI:HR:VS:2024:1",
      },
    ]);
  });

  it("stands beside the four older types without a trace in their entries", () => {
    const book = record("book", { title: "Knjiga", place: "Lipovac", publisher: "Naklada" });
    for (const format of ["bibtex", "ris"] as const) {
      const alone = write(format, book).trimEnd();
      expect(write(format, book, full("interview")).startsWith(alone)).toBe(true);
    }
    const drafts = parseBibliographyRecords("csl-json", write("csl-json", book, full("patent")));
    expect(drafts).toMatchObject({ ok: true, entries: [{ index: 0 }] });
  });
});

it("writes the four older types byte for byte as before", () => {
  const four = [
    record("book", { ...COMMON, url: undefined, place: "Lipovac", publisher: "Naklada" }),
    record("article", { ...COMMON, url: undefined, journal: "Časopis", volume: "5", issue: "2" }),
    record("chapter", {
      ...COMMON,
      url: undefined,
      place: "b. m.",
      publisher: "Naklada",
      bookTitle: "Zbornik",
      editors: [person("Marić", "Petra")],
    }),
    record("web", COMMON),
    ...["book", "article", "chapter", "web"].map((type) => record(type, { title: "Naslov" })),
  ];
  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  // Taken from the export as it was before the added types.
  expect(IMPORT_FORMATS.map((format) => hash(write(format, ...four)))).toEqual([
    "342530beada0af2db4f40f0456415d3e1129bf5e83f67e08419cf50ee4d0e11f",
    "72e4e4a23ecc64adebb7fb92818b7618755278c7bb368fe47b5dbf490fb1844f",
    "c630e35b81f148589a94b8ebded4f40370a410f747f6beb8a2eafc211ac5cb4b",
  ]);
});
