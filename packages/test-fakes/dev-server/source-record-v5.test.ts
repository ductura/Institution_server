import { Value } from "@sinclair/typebox/value";
import { describe, expect, it } from "vitest";

import {
  WorkSourceEntry,
  WorkSourceEntryRecord,
  WorkSourceRecordV5,
  WorkSourceV5,
} from "../../../server/contracts/index.ts";
import {
  listedMissing,
  missingSourceFields,
  SOURCE_TYPES,
  SOURCE_TYPES_V5,
  validateSources,
  type ValidationError,
} from "../../../server/domain/index.ts";

const SOURCE = "00000000-0000-4000-8000-00000000c0a1";

// ED-POB-26-SRV: here because an area under server/ may import only one of the two; the contract and the validator of document v5 accept the same records.
describe("the v5 source record of a work", () => {
  const PERSON = { kind: "person", family: "Izmišljeni", given: "Autor" };
  const ORGANIZATION = { kind: "organization", name: "Izmišljena udruga" };
  const people = (count: number) => Array.from({ length: count }, () => PERSON);
  const VALUES: Record<string, readonly unknown[]> = {
    title: ["a", "a".repeat(1000), "a".repeat(1001), "", " a", "a\u202eb", 1],
    authors: [[PERSON], [ORGANIZATION], people(50), people(51), [], [{ kind: "person" }]],
    year: [1000, 9999, 999, 10000, 2024.5, "2024"],
    pages: ["1", "1".repeat(50), "1".repeat(51)],
    accessed: ["2024-02-29", "2026-02-29", ""],
    doi: ["10.1234/x", "10.1234/X", `10.1234/${"x".repeat(292)}`, `10.1234/${"x".repeat(293)}`],
    // The check digit is the server's, as for the DOI and ISBN fields of student.work-sources.put.
    isbn: ["9780000000002", "123", "978-0-0"],
    edition: ["2.", "a".repeat(100), "a".repeat(101)],
    translator: [[PERSON], people(20), people(21), [], [ORGANIZATION]],
    series: ["a".repeat(300), "a".repeat(301)],
    place: ["a".repeat(200), "a".repeat(201)],
    publisher: ["a".repeat(300), "a".repeat(301)],
    journal: ["a".repeat(500), "a".repeat(501)],
    volume: ["a".repeat(50), "a".repeat(51)],
    issue: ["a".repeat(50), "a".repeat(51)],
    bookTitle: ["a".repeat(1000), "a".repeat(1001)],
    editors: [[PERSON], people(20), people(21), [], [ORGANIZATION]],
    url: ["https://izvor.example.invalid", "ftp://x"],
    institution: ["a".repeat(300), "a".repeat(301)],
    thesisKind: ["undergraduate", "graduate", "specialist", "doctoral", "master"],
    gazette: ["a".repeat(300), "a".repeat(301)],
    gazetteIssue: ["a".repeat(100), "a".repeat(101)],
    celex: ["32016R0679", "C2020/123", "32016r0679", "1", `32016R${"0".repeat(31)}`],
    eli: ["http://data.europa.eu/eli/reg/2016/679/oj", "/eli/x", "eli/x", "/eli/ x", "/eli/"],
    court: ["a".repeat(300), "a".repeat(301)],
    caseNumber: ["a".repeat(100), "a".repeat(101)],
    decisionDate: ["2024-02-29", "2026-02-29", "2026"],
    ecli: [
      "ECLI:HR:IZM:2024:1",
      "ECLI:hr:IZM:2024:1",
      "HR:1",
      `ECLI:HR:IZM:2024:${"1".repeat(26)}`,
    ],
    archive: ["a".repeat(300), "a".repeat(301)],
    collection: ["a".repeat(300), "a".repeat(301)],
    signature: ["a".repeat(100), "a".repeat(101)],
    standardNumber: ["a".repeat(100), "a".repeat(101)],
    patentNumber: ["a".repeat(100), "a".repeat(101)],
    office: ["a".repeat(300), "a".repeat(301)],
    repository: ["a".repeat(300), "a".repeat(301)],
    version: ["a".repeat(100), "a".repeat(101)],
    interviewer: [[PERSON], people(20), people(21), [], [ORGANIZATION]],
    interviewDate: ["2024-02-29", "2026-02-29"],
    medium: ["a".repeat(200), "a".repeat(201)],
    holder: ["a".repeat(300), "a".repeat(301)],
    duration: ["a".repeat(100), "a".repeat(101)],
    archiveUrl: [
      "https://arhiva.example.invalid/web/2026/https://izvor.example.invalid/a?b=1",
      "https://arhiva.example.invalid",
      `https://a.invalid/${"x".repeat(2030)}`,
      `https://a.invalid/${"x".repeat(2031)}`,
      "http://arhiva.example.invalid/a",
      "https://Arhiva.example.invalid/a",
      "https://ime@arhiva.example.invalid/a",
      "https://arhiva.example.invalid:8443/a",
      "https://127.0.0.1/a",
      "https://[::1]/a",
      "https://localhost/a",
      "https://-a.invalid/a",
      "https://a..invalid/a",
      "https://arhiva.example.invalid?a",
      "https://arhiva.example.invalid/a b",
      "https://arhiva.example.invalid/a\n",
      "https://arhiva.example.invalid/č",
      "",
      null,
    ],
    missing: [[]],
  };
  const inDomain = (record: object) => {
    const errors: ValidationError[] = [];
    validateSources([record], errors, 5);
    return errors.length === 0;
  };

  it.each(SOURCE_TYPES_V5)(
    "agrees on every field of a %s, absent, at its bound and past it",
    (type) => {
      const bare = { id: SOURCE, type, title: "Izmišljeni naslov" };
      // ED-FAK-04-SRV: the older record keeps to the first four types.
      const older = (SOURCE_TYPES as readonly string[]).includes(type);
      expect(Value.Check(WorkSourceRecordV5, bare)).toBe(older);
      expect(Value.Check(WorkSourceEntryRecord, bare)).toBe(true);
      expect(inDomain(bare)).toBe(true);
      for (const [field, values] of Object.entries(VALUES)) {
        for (const value of values) {
          const record = { ...bare, [field]: value };
          const label = `${field} ${JSON.stringify(value).slice(0, 60)}`;
          expect(Value.Check(WorkSourceEntryRecord, record), label).toBe(inDomain(record));
          expect(Value.Check(WorkSourceRecordV5, record), label).toBe(older && inDomain(record));
        }
      }
      expect(Value.Check(WorkSourceEntryRecord, { id: bare.id, type })).toBe(false);
      const at = "2026-11-20T10:00:00.000Z";
      // TEH-18: the contract cannot name the designation of a standard, so the server does not list it.
      const missing = listedMissing(bare);
      const source = { id: bare.id, record: bare, missing, requirement: null };
      const full = { ...source, createdAt: at, updatedAt: at };
      expect(Value.Check(WorkSourceV5, full)).toBe(older);
      const unfiltered = { ...full, hasStyleRule: older, missing: missingSourceFields(bare) };
      expect(Value.Check(WorkSourceEntry, unfiltered)).toBe(type !== "standard");
      expect(Value.Check(WorkSourceEntry, { ...full, hasStyleRule: older })).toBe(true);
    },
  );
});
