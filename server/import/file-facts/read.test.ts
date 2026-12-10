// PROC-META-SRV: the facts a DOCX or ODT states about itself. Only the fields of the contract
// (server/contracts/import/file-facts.ts), never a person's name, an e-mail, a title, the file
// name or an rsid value. Every package is built in memory from invented text.
import { describe, expect, it } from "vitest";

import {
  IMPORT_READ_LIMITS,
  IMPORT_FILE_FACT_KEYS,
  isImportFileFactsV1,
} from "../../contracts/index.ts";
import {
  DOCX_APP,
  DOCX_CORE,
  EMAIL,
  factsDocx,
  factsOdt,
  ODT_META,
  PERSON,
  RSID_VALUES,
} from "../../../test-support/file-facts/index.ts";
import { readDocx, readOdt } from "../index.ts";

import {
  applicationOf,
  minutesOfDuration,
  NO_FILE_FACTS,
  readFileFacts,
  statedTimeOf,
  versionOf,
} from "./index.ts";

const docxFacts = (bytes: Uint8Array) => readFileFacts(bytes, "docx", IMPORT_READ_LIMITS);
const odtFacts = (bytes: Uint8Array) => readFileFacts(bytes, "odt", IMPORT_READ_LIMITS);

/** No person's name, e-mail, title or rsid value anywhere in the result. */
function expectNothingPersonal(value: unknown): void {
  const text = JSON.stringify(value);
  for (const leak of [PERSON, "Lorem", "Ipsum", EMAIL, "@", "Seminar", "d.o.o", ...RSID_VALUES])
    expect(text).not.toContain(leak);
}

describe("file facts: DOCX", () => {
  it("reads exactly the facts of the contract from a package the import reader accepts", () => {
    const bytes = factsDocx();
    expect(readDocx(bytes, IMPORT_READ_LIMITS).ok).toBe(true);
    const facts = docxFacts(bytes);
    expect(facts).toEqual({
      createdAt: "2026-11-02T08:15Z",
      modifiedAt: "2026-11-20T20:03Z",
      editingMinutes: 134,
      revisionCount: 7,
      application: "Microsoft Word",
      applicationVersion: "16.0000",
      trackedChangeCount: 3,
      rsidCount: 3,
    });
    expect(Object.keys(facts)).toEqual([...IMPORT_FILE_FACT_KEYS]);
    expect(isImportFileFactsV1(facts)).toBe(true);
  });

  it("never lets a name from dc:creator, cp:lastModifiedBy, w:author or an rsid value through", () => {
    expectNothingPersonal(docxFacts(factsDocx()));
  });

  it("a program field holding a person's name is 'other', never the name", () => {
    const app = DOCX_APP.replace("Microsoft Office Word", PERSON).replace("16.0000", EMAIL);
    const facts = docxFacts(factsDocx({ app }));
    expect(facts.application).toBe("other");
    expect(facts.applicationVersion).toBeNull();
    expectNothingPersonal(facts);
  });

  it("a name or e-mail written into a time or number field is null, never kept", () => {
    const core = DOCX_CORE.replace("2026-11-02T08:15:42Z", PERSON)
      .replace("<cp:revision>7", `<cp:revision>${EMAIL}`)
      .replace("2026-11-20T21:03:00+01:00", "2026-02-30T10:00:00Z");
    const app = DOCX_APP.replace("<TotalTime>134", `<TotalTime>${PERSON}`);
    const facts = docxFacts(factsDocx({ core, app }));
    expect(facts.createdAt).toBeNull();
    expect(facts.modifiedAt).toBeNull();
    expect(facts.revisionCount).toBeNull();
    expect(facts.editingMinutes).toBeNull();
    expectNothingPersonal(facts);
  });

  it("empty or missing properties give null facts; the body is still counted", () => {
    const facts = docxFacts(factsDocx({ core: null, app: null }));
    expect(facts).toEqual({ ...NO_FILE_FACTS, trackedChangeCount: 3, rsidCount: 3 });
    const empty = docxFacts(
      factsDocx({
        core: DOCX_CORE.replace(/<dcterms:created[^]*?<\/dcterms:modified>/u, "").replace(
          "<cp:revision>7</cp:revision>",
          "<cp:revision></cp:revision>",
        ),
        app: DOCX_APP.replace(
          /<Application>[^<]*<\/Application><AppVersion>[^<]*<\/AppVersion>/u,
          "",
        ),
        body: "<w:p><w:r><w:t>Bez promjena.</w:t></w:r></w:p>",
      }),
    );
    expect(empty).toEqual({
      ...NO_FILE_FACTS,
      editingMinutes: 134,
      trackedChangeCount: 0,
      rsidCount: 0,
    });
  });

  it("manipulated numbers outside the contract are null", () => {
    for (const value of ["-1", "1.5", "1e3", "99999999999", " "]) {
      const facts = docxFacts(
        factsDocx({ app: DOCX_APP.replace("<TotalTime>134", `<TotalTime>${value}`) }),
      );
      expect(facts.editingMinutes).toBeNull();
    }
  });

  it("bytes that are not a package give every fact null", () => {
    expect(docxFacts(new Uint8Array([1, 2, 3]))).toEqual(NO_FILE_FACTS);
  });
});

describe("file facts: ODT", () => {
  it("reads exactly the facts of the contract from a package the import reader accepts", () => {
    const bytes = factsOdt();
    expect(readOdt(bytes, IMPORT_READ_LIMITS).ok).toBe(true);
    expect(odtFacts(bytes)).toEqual({
      createdAt: "2026-10-30T09:12",
      modifiedAt: "2026-11-21T18:40",
      editingMinutes: 1563,
      revisionCount: 12,
      application: "LibreOffice",
      applicationVersion: "7.6.4.1",
      trackedChangeCount: 2,
      rsidCount: null,
    });
  });

  it("never lets meta:initial-creator, dc:creator or a change author through", () => {
    expectNothingPersonal(odtFacts(factsOdt()));
  });

  it("a meta.xml with names in every fact field keeps none of them", () => {
    const meta = ODT_META.replace("2026-10-30T09:12:05.123456789", PERSON)
      .replace("P1DT2H3M59S", EMAIL)
      .replace("<meta:editing-cycles>12", `<meta:editing-cycles>${PERSON}`)
      .replace(/LibreOffice\/7[^<]*/u, `${PERSON}/${EMAIL}`);
    const facts = odtFacts(factsOdt(meta));
    expect(facts).toMatchObject({
      createdAt: null,
      editingMinutes: null,
      revisionCount: null,
      application: "other",
      applicationVersion: null,
    });
    expectNothingPersonal(facts);
  });

  it("no meta.xml and no tracked changes", () => {
    expect(odtFacts(factsOdt(null, "<text:p>Tekst.</text:p>"))).toEqual({
      ...NO_FILE_FACTS,
      trackedChangeCount: 0,
    });
  });
});

describe("file facts: the parts", () => {
  it.each([
    ["2026-11-02T08:15:42Z", "2026-11-02T08:15Z"],
    ["2026-11-02T00:15:00+01:00", "2026-11-01T23:15Z"],
    ["2026-11-02T08:15", "2026-11-02T08:15"],
    ["2026-11-02T08:15:42.25", "2026-11-02T08:15"],
    ["2026-13-02T08:15:00Z", null],
    ["2026-02-29T08:15:00Z", null],
    ["1899-12-31T23:59:00Z", null],
    ["2026-11-02T24:00:00Z", null],
    ["2026-11-02T08:15:00+15:00", null],
    ["2026-11-02", null],
    [PERSON, null],
  ])("stated time %s", (text, expected) => {
    expect(statedTimeOf(text)).toBe(expected);
  });

  it.each([
    ["PT0S", 0],
    ["PT59S", 0],
    ["PT1M", 1],
    ["P2D", 2880],
    ["PT1H30M", 90],
    ["P", null],
    ["PT", null],
    ["P1Y", null],
    ["-PT1M", null],
    ["PT1.5M", null],
  ])("editing duration %s", (text, expected) => {
    expect(minutesOfDuration(text)).toBe(expected);
  });

  it.each([
    ["Microsoft Office Word", "Microsoft Word"],
    ["Microsoft Macintosh Word", "Microsoft Word"],
    ["MicrosoftOffice/16.0 MicrosoftWord", "Microsoft Word"],
    ["LibreOffice/24.2.1.2$Windows_X86_64", "LibreOffice"],
    ["OpenOffice.org/3.4$Win32", "Apache OpenOffice"],
    ["ONLYOFFICE/8.0.1.31", "ONLYOFFICE"],
    ["WPS Office_12.2", "WPS Office"],
    ["Pages", "Apple Pages"],
    ["Google Docs", "Google Docs"],
    ["Ana Anić", "other"],
    [null, null],
  ])("program %s", (text, expected) => {
    expect(applicationOf(text)).toBe(expected);
  });

  it.each([
    ["16.0000", "16.0000"],
    ["LibreOffice/7.6.4.1$Linux", "7.6.4.1"],
    ["MicrosoftOffice/16.0 MicrosoftWord", "16.0"],
    ["Ana Anić", null],
    ["1.2.3.4.5", null],
    ["x/1234567", null],
  ])("version %s", (text, expected) => {
    expect(versionOf(text)).toBe(expected);
  });
});
