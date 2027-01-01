// ED-FAK-04-SRV: the source types only document v5 has, read from a file of a reference manager.
import { describe, expect, it } from "vitest";
import {
  ADDED_SOURCE_TYPES,
  SOURCE_TYPES_NOT_WRITTEN,
  type DocumentSourceV5,
} from "../document/index.ts";
import {
  IMPORT_FORMATS,
  parseBibliographyEntries,
  parseBibliographyRecords,
  serializeBibliography,
  type ImportFormat,
} from "./index.ts";

const every = () => true;
const person = (family: string, given: string) => ({ kind: "person", family, given });
const OWN: Record<(typeof ADDED_SOURCE_TYPES)[number], object> = {
  thesis: { institution: "Fakultet A", thesisKind: "doctoral", place: "Lipovac" },
  legislation: {
    gazette: "Službeni list {A} & B",
    gazetteIssue: "12/24",
    celex: "32016R0679",
    eli: "http://data.example.eu/eli/reg_a/2016/679/oj#a%20b",
  },
  caseLaw: {
    court: "Sud A",
    caseNumber: "P-1/2024",
    decisionDate: "2024-02-09",
    ecli: "ECLI:HR:VS:2024:1",
  },
  archival: { archive: "Arhiv A", collection: "Fond 7: spisi", signature: "HR-7-15" },
  standard: { standardNumber: "HRN 690", publisher: "Zavod A" },
  patent: { patentNumber: "HR20240001", office: "Ured A" },
  dataset: { repository: "Repozitorij A", version: "v3" },
  software: { publisher: "Naklada A", version: "4.2" },
  interview: {
    interviewer: [person("Marić", "Petra"), person("Babić", "Ivo")],
    interviewDate: "2024-05-17",
  },
  artwork: { medium: "ulje na platnu", holder: "Galerija A" },
  audiovisual: { medium: "film", publisher: "Naklada B", duration: "95 min" },
};
const COMMON = {
  title: "Naslov {A} & B",
  authors: [person("Horvat", "Ana"), { kind: "organization", name: "Zavod B" }],
  year: 2023,
  url: "https://example.hr/a_b",
  accessed: "2026-03-07",
  pages: "12-34",
  edition: "2. izd.",
  series: "Niz A",
  translator: [person("Kovač", "Iva")],
  doi: "10.1234/abc",
};
const write = (format: ImportFormat, fields: object) => {
  const record = { id: "00000000-0000-4000-8000-00000000c0a1", ...fields } as DocumentSourceV5;
  const undated = record.year === undefined;
  return serializeBibliography(format, [
    { record, doi: record.doi ?? null, isbn: record.isbn ?? null, undated },
  ]);
};
const drafts = (format: ImportFormat, text: string, written: () => boolean = every) => {
  const file = parseBibliographyEntries(format, text, written);
  return file.ok ? [...file.entries.map(({ draft }) => draft), ...file.rejected] : file;
};

describe("an exported source read back", () => {
  it.each(ADDED_SOURCE_TYPES)("%s: is the same record in every format", (type) => {
    const own = OWN[type];
    const withoutYear = { ...COMMON, year: undefined };
    for (const format of IMPORT_FORMATS) {
      for (const one of [
        { type, ...COMMON, ...own },
        { type, title: "Naslov" },
        { type, title: "Naslov", ...own },
        { type, ...withoutYear, ...own },
        ...Object.entries(own).map(([field, value]) => ({ type, title: "N", [field]: value })),
      ]) {
        const expected = JSON.parse(JSON.stringify(one)) as object;
        expect(drafts(format, write(format, one)), format).toEqual([expected]);
      }
    }
  });

  it.each(["doctoral", "graduate", "undergraduate", "specialist"])("a %s thesis", (thesisKind) => {
    const one = { type: "thesis", title: "Rad", thesisKind };
    for (const format of IMPORT_FORMATS) expect(drafts(format, write(format, one))).toEqual([one]);
  });

  it("is read as before while its type may not be written", () => {
    // By name, so that opening the types changes this test only on purpose.
    const closed = ADDED_SOURCE_TYPES.filter((type) => SOURCE_TYPES_NOT_WRITTEN.includes(type));
    for (const type of closed)
      for (const format of IMPORT_FORMATS) {
        const text = write(format, { type, ...COMMON, ...OWN[type] });
        expect(parseBibliographyEntries(format, text)).toEqual(
          parseBibliographyRecords(format, text),
        );
      }
  });
});

describe("a file of another program", () => {
  it.each([
    [
      "bibtex",
      "@phdthesis{a, title={R}, school={F}}",
      { institution: "F", thesisKind: "doctoral" },
    ],
    [
      "bibtex",
      "@mastersthesis{a, title={R}, school={F}, location={L}}",
      { institution: "F", thesisKind: "graduate", place: "L" },
    ],
    ["bibtex", "@thesis{a, title={R}, type={Završni rad}}", { thesisKind: "undergraduate" }],
    ["bibtex", "@thesis{a, title={R}, type={mathesis}}", { thesisKind: "graduate" }],
    ["ris", "TY  - THES\nTI  - R\nM3  - Doktorska disertacija\nER  - ", { thesisKind: "doctoral" }],
    ["ris", "TY  - THES\nTI  - R\nM3  - Ph.D. thesis\nER  - ", { thesisKind: "doctoral" }],
    ["ris", "TY  - THES\nTI  - R\nM3  - Specijalistički rad\nER  - ", { thesisKind: "specialist" }],
    // No kind of ours: the field stays empty rather than guessed.
    ["ris", "TY  - THES\nTI  - R\nM3  - Habilitacija\nER  - ", {}],
  ] as const)("%s thesis %#", (format, text, own) => {
    expect(drafts(format, text)).toEqual([{ type: "thesis", title: "R", ...own }]);
  });

  it.each([
    ["Prijediplomski završni rad", "undergraduate"],
    ["Sveučilišni preddiplomski završni rad", "undergraduate"],
    ["Završni rad prijediplomskog studija", "undergraduate"],
    ["B.Sc. thesis", "undergraduate"],
    ["B. Sc. thesis", "undergraduate"],
    ["BA thesis", "undergraduate"],
    ["bathesis", "undergraduate"],
    ["Undergraduate thesis", "undergraduate"],
    ["Sveučilišni diplomski rad", "graduate"],
    ["Završni rad diplomskog studija", "graduate"],
    ["Integrirani prijediplomski i diplomski studij", "graduate"],
    ["Master's thesis", "graduate"],
    ["M.Sc. thesis", "graduate"],
    ["MA thesis", "graduate"],
    ["Poslijediplomski specijalistički rad", "specialist"],
    ["Poslijediplomski doktorski rad", "doctoral"],
    ["Ph. D. thesis", "doctoral"],
    // None of ours: the type of the entry must not stand in for what the file states.
    ["Magistarski rad", undefined],
    ["Seminarski rad", undefined],
    ["Poslijediplomski završni rad", undefined],
    ["Postgraduate thesis", undefined],
    ["Post-graduate thesis", undefined],
    // Nothing stated: the type of the entry is the only word on it.
    ["", "of the entry"],
    ["--", "of the entry"],
  ] as const)("the stated kind %j goes before the type of the entry", (stated, expected) => {
    for (const [type, ofEntry] of [
      ["phdthesis", "doctoral"],
      ["mastersthesis", "graduate"],
      ["thesis", undefined],
    ] as const) {
      const thesisKind = expected === "of the entry" ? ofEntry : expected;
      expect(drafts("bibtex", `@${type}{a, title={R}, type={${stated}}}`)).toEqual([
        { type: "thesis", title: "R", ...(thesisKind === undefined ? {} : { thesisKind }) },
      ]);
    }
  });

  it("a film", () => {
    const film = [{ type: "audiovisual", title: "F" }];
    expect(drafts("bibtex", "@movie{a, title={F}}")).toEqual(film);
    expect(drafts("ris", "TY  - MPCT\nTI  - F\nER  - ")).toEqual(film);
    expect(drafts("csl-json", '[{"type":"motion_picture","title":"F"}]')).toEqual(film);
  });

  it("a wide type of the format without our name is read as before", () => {
    for (const [format, text] of [
      ["bibtex", "@misc{a, title={R}, url={https://example.hr/}}"],
      ["ris", "TY  - GEN\nTI  - R\nER  - "],
      ["csl-json", '[{"type":"document","title":"R"}]'],
    ] as const)
      expect(parseBibliographyEntries(format, text, every)).toEqual(
        parseBibliographyRecords(format, text),
      );
  });

  it("a decision with only its year has a year and no made up date", () => {
    const only = [{ type: "caseLaw", title: "P", year: 2024 }];
    expect(drafts("ris", "TY  - CASE\nTI  - P\nDA  - 2024\nER  - ")).toEqual(only);
    expect(drafts("bibtex", "@jurisdiction{a, title={P}, date={2024}}")).toEqual(only);
    const csl = '[{"type":"legal_case","title":"P","issued":{"date-parts":[[2024]]}}]';
    expect(drafts("csl-json", csl)).toEqual(only);
  });

  it("refuses what the record cannot hold whole, and an entry without a title", () => {
    const refused = (reason: string) => [{ index: 0, reason }];
    const bad = refused("invalid_record");
    expect(drafts("bibtex", "@legislation{a, title={Z}, celex={nije}}")).toEqual(bad);
    expect(drafts("bibtex", `@patent{a, title={P}, number={${"1".repeat(101)}}}`)).toEqual(bad);
    expect(
      drafts("bibtex", "@misc{a, entrysubtype={interview}, title={R}, interviewer={{Zavod}}}"),
    ).toEqual(bad);
    expect(
      drafts("csl-json", '[{"type":"interview","title":"R","interviewer":[{"literal":"Zavod"}]}]'),
    ).toEqual(bad);
    expect(drafts("ris", "TY  - PAT\nM1  - 1\nER  - ")).toEqual(refused("missing_title"));
  });

  it("a name of a type is no key of an object", () => {
    for (const name of ["__proto__", "constructor", "toString"]) {
      expect(drafts("csl-json", JSON.stringify([{ type: name, title: "R" }]))).toMatchObject([
        { reason: "unsupported_type" },
      ]);
    }
  });
});
