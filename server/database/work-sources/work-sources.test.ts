// The work source port over a fake withActor: the full record check before
// the database, DOI and ISBN in their one spelling, the RPC and its
// parameters, the confirmed row inside the transaction and the refusals as
// outcomes. Every value is invented.
import { describe, expect, it } from "vitest";

import type { ActorTransaction, WithActor } from "../index.ts";
import { createWorkSources, isWorkSourceDoi, isWorkSourceIsbn } from "./work-sources.ts";

const TOKEN = "izmisljeni-token-studenta-00000000000000001";
const ASSIGNMENT = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c01";
const STUDENT = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c02";
const SOURCE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AT = new Date("2026-11-20T10:00:00.000Z");
const RECORD = {
  id: SOURCE,
  type: "book",
  authors: [{ kind: "person", family: "Izmišljenić", given: "Mara" }],
  year: 2024,
  title: "Kućno kompostiranje",
  place: "Zagreb",
  publisher: "Izmišljena naklada",
};
const ROW = {
  id: SOURCE,
  record: RECORD,
  doi: null,
  isbn: "9789530000001",
  undated: false,
  requirement: null,
  createdAt: AT,
  updatedAt: AT,
};
const coded = (code: string) => Object.assign(new Error("izmišljeno"), { code });

/** Each transaction answers its statements from `answers` in order; a throw rolls back. */
function fake(...answers: (unknown[] | Error)[]) {
  const seen: { sql: string; values: readonly unknown[] }[] = [];
  let rolledBack = 0;
  const withActor = (async (_token, fn) => {
    try {
      return await fn({
        async query(sql: string, values: readonly unknown[] = []) {
          seen.push({ sql, values });
          const next = answers.shift() ?? [];
          if (next instanceof Error) throw next;
          return { rows: next, rowCount: next.length };
        },
      } as unknown as ActorTransaction);
    } catch (error) {
      rolledBack += 1;
      throw error;
    }
  }) as WithActor;
  return { port: createWorkSources(withActor), seen, rolledBack: () => rolledBack };
}

describe("DOI and ISBN spelling", () => {
  it.each([
    ["10.1000/izmisljeno.2024", true],
    ["10.1000/Izmisljeno", false],
    ["doi:10.1000/x", false],
    ["10.1000/a b", false],
    [`10.1000/${"a".repeat(293)}`, false],
  ])("DOI %s: %s", (doi, ok) => expect(isWorkSourceDoi(doi)).toBe(ok));

  it.each([
    ["9789530000001", true],
    ["9789530000000", false],
    ["953000009X", true],
    ["9530000001", false],
    ["978-953-0-00000-0", false],
    ["9771234567890", false],
  ])("ISBN %s: %s", (isbn, ok) => expect(isWorkSourceIsbn(isbn)).toBe(ok));
});

describe("save", () => {
  it("sends the checked record through save_work_source and returns the saved row", async () => {
    const { port, seen } = fake([ROW]);
    const outcome = await port.save(TOKEN, {
      assignmentId: ASSIGNMENT,
      record: RECORD,
      isbn: "9789530000001",
    });
    expect(outcome).toEqual({
      status: "saved",
      source: { ...ROW, createdAt: AT.toISOString(), updatedAt: AT.toISOString() },
    });
    expect(seen).toHaveLength(1);
    expect(JSON.parse(String(seen[0]?.values[1]))).toEqual(RECORD);
    expect(seen[0]?.sql).toContain("institution.save_work_source(");
    expect(seen[0]?.values).toEqual([ASSIGNMENT, expect.any(String), null, "9789530000001", false]);
  });

  it.each([
    ["an unknown field", { ...RECORD, note: "bilješka" }],
    ["a missing publisher", { ...RECORD, publisher: undefined }],
    ["a title with a leading blank", { ...RECORD, title: " Naslov" }],
    ["a year as text", { ...RECORD, year: "2024" }],
    ["an array", [RECORD]],
  ])("refuses %s before the database", async (_label, record) => {
    const { port, seen } = fake();
    expect(await port.save(TOKEN, { assignmentId: ASSIGNMENT, record })).toEqual({
      status: "invalid_input",
    });
    expect(seen).toEqual([]);
  });

  it.each([
    { doi: "10.1000/X" },
    { isbn: "9789530000000" },
    { undated: "da" as unknown as boolean },
  ])("refuses %o before the database", async (extra) => {
    const { port, seen } = fake();
    expect(await port.save(TOKEN, { assignmentId: ASSIGNMENT, record: RECORD, ...extra })).toEqual({
      status: "invalid_input",
    });
    expect(seen).toEqual([]);
  });

  it.each([
    ["ZD401", { status: "unauthorized" }],
    ["ZD403", { status: "not_found" }],
    ["ZD422", { status: "invalid_input" }],
  ])("maps %s to an outcome", async (code, outcome) => {
    const { port } = fake(coded(code));
    expect(await port.save(TOKEN, { assignmentId: ASSIGNMENT, record: RECORD })).toEqual(outcome);
  });

  it("rolls back when the answer is not the saved source", async () => {
    const { port, rolledBack } = fake([{ ...ROW, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }]);
    await expect(port.save(TOKEN, { assignmentId: ASSIGNMENT, record: RECORD })).rejects.toThrow(
      "unconfirmed work source",
    );
    expect(rolledBack()).toBe(1);
  });

  it("throws any other database error", async () => {
    const { port } = fake(coded("57014"));
    await expect(port.save(TOKEN, { assignmentId: ASSIGNMENT, record: RECORD })).rejects.toThrow(
      "izmišljeno",
    );
  });
});

// ED-POB-26-SRV: the list as document v5 holds it.
describe("listRecords and saveRecord", () => {
  const INCOMPLETE = { id: SOURCE, type: "book", title: "Kućno kompostiranje", series: "Vrt" };
  const HELD = { ...ROW, isbn: null, undated: true, record: INCOMPLETE };

  it("puts the DOI and the ISBN in the record, drops the year of an undated one, names what lacks", async () => {
    const { port, seen } = fake([
      { ...ROW, doi: "10.1000/x" },
      { ...ROW, isbn: null, undated: true, requirement: "required" },
      HELD,
    ]);
    const undated: Partial<typeof RECORD> = { ...RECORD };
    delete undated.year;
    const outcome = await port.listRecords(TOKEN, ASSIGNMENT);
    expect(outcome.status === "read" && outcome.sources).toMatchObject([
      { record: { ...RECORD, doi: "10.1000/x", isbn: ROW.isbn }, missing: [], requirement: null },
      { record: undated, missing: ["year"], requirement: "required" },
      { record: INCOMPLETE, missing: ["authors", "year", "place", "publisher"] },
    ]);
    expect(outcome.status === "read" && outcome.sources[1]?.record).not.toHaveProperty("year");
    expect(seen).toEqual([
      { sql: expect.stringContaining("institution.work_source_records("), values: [ASSIGNMENT] },
    ]);
  });

  it("reads the sources of every type apart, and says which have a style rule", async () => {
    const added = {
      id: SOURCE,
      type: "caseLaw",
      title: "Izmišljena presuda",
      caseNumber: "I-1/24",
    };
    const rows = [HELD, { ...HELD, record: added }];
    const { port, seen } = fake(rows, rows);
    expect(await port.listEntries(TOKEN, ASSIGNMENT)).toMatchObject({
      status: "read",
      sources: [
        {
          record: INCOMPLETE,
          missing: ["authors", "year", "place", "publisher"],
          hasStyleRule: true,
        },
        { record: added, missing: ["court", "decisionDate"], hasStyleRule: false },
      ],
    });
    expect(seen).toEqual([
      { sql: expect.stringContaining("institution.work_source_entries("), values: [ASSIGNMENT] },
    ]);
    // The older list never takes such a row, even if the database gave one.
    await expect(port.listRecords(TOKEN, ASSIGNMENT)).rejects.toThrow("invalid work source row");
  });

  it("leaves the designation of a standard out of missing, which the contract cannot name", async () => {
    const record = { id: SOURCE, type: "standard", title: "Ogledna norma" };
    const { port } = fake([{ ...HELD, record }]);
    expect(await port.listEntries(TOKEN, ASSIGNMENT)).toMatchObject({
      status: "read",
      sources: [{ record, missing: [] }],
    });
  });

  it("saves an entry, and refuses an unknown type or a closed field before the database", async () => {
    const { port, seen } = fake([HELD]);
    expect(
      await port.saveEntry(TOKEN, { assignmentId: ASSIGNMENT, record: INCOMPLETE }),
    ).toMatchObject({ status: "saved", source: { record: INCOMPLETE, hasStyleRule: true } });
    expect(seen[0]?.sql).toContain("institution.save_work_source_entry(");
    expect(seen[0]?.values).toEqual([ASSIGNMENT, expect.any(String), null, null, true, true]);
    for (const type of ["film"]) {
      const record = { ...INCOMPLETE, type };
      expect(await port.saveEntry(TOKEN, { assignmentId: ASSIGNMENT, record })).toEqual({
        status: "invalid_input",
      });
      expect(await port.saveRecord(TOKEN, { assignmentId: ASSIGNMENT, record })).toEqual({
        status: "invalid_input",
      });
    }
    const archived = { ...INCOMPLETE, type: "web", archiveUrl: "https://arhiva.invalid/a" };
    const input = { assignmentId: ASSIGNMENT, record: archived };
    expect(await port.saveEntry(TOKEN, input)).toEqual({ status: "invalid_input" });
    expect(await port.saveRecord(TOKEN, input)).toEqual({ status: "invalid_input" });
    expect(await port.importEntry(TOKEN, input)).toEqual({ status: "invalid_input" });
    expect(seen).toHaveLength(1);
  });

  it("refuses a bad id and maps the refusals; a row that is no v5 source throws", async () => {
    const { port, seen } = fake(coded("ZD401"), coded("ZD403"), [
      { ...HELD, record: { ...INCOMPLETE, note: "x" } },
    ]);
    expect(await port.listRecords(TOKEN, "nije-uuid")).toEqual({ status: "not_found" });
    expect(seen).toEqual([]);
    expect(await port.listRecords(TOKEN, ASSIGNMENT)).toEqual({ status: "unauthorized" });
    expect(await port.listRecords(TOKEN, ASSIGNMENT)).toEqual({ status: "not_found" });
    await expect(port.listRecords(TOKEN, ASSIGNMENT)).rejects.toThrow("invalid work source row");
  });

  it.each([
    ["an incomplete one is extended", INCOMPLETE, [null, null, true, true]],
    [
      "one with a field only v5 has is extended",
      { ...RECORD, edition: "2. izdanje" },
      [null, null, false, true],
    ],
    [
      "one v2 can hold stays a v2 record beside its DOI and ISBN",
      { ...RECORD, doi: "10.1000/x", isbn: "9789530000001" },
      ["10.1000/x", "9789530000001", false, false],
    ],
  ])("saves a v5 record: %s", async (_label, record, rest) => {
    const {
      doi = null,
      isbn = null,
      ...held
    } = { doi: null, isbn: null, ...record } as Record<string, unknown>;
    const { port, seen } = fake([{ ...ROW, record: held, doi, isbn, undated: rest[2] }]);
    expect(await port.saveRecord(TOKEN, { assignmentId: ASSIGNMENT, record })).toMatchObject({
      status: "saved",
      source: { id: SOURCE, record },
    });
    expect(seen[0]?.sql).toContain("institution.save_work_source_record(");
    expect(JSON.parse(String(seen[0]?.values[1]))).toEqual(held);
    expect(seen[0]?.values).toEqual([ASSIGNMENT, expect.any(String), ...rest]);
  });

  it.each([
    ["no title", { id: SOURCE, type: "book" }],
    ["a field of another type", { ...INCOMPLETE, journal: "Vrt" }],
    ["a stored mark", { ...INCOMPLETE, missing: ["authors"] }],
    [
      "an archive link, until the client reads it",
      { id: SOURCE, type: "web", title: "Vrt", archiveUrl: "https://arhiva.invalid/a" },
    ],
    ["an empty author list", { ...INCOMPLETE, authors: [] }],
    ["an ISBN with a wrong check digit", { ...INCOMPLETE, isbn: "9789530000000" }],
  ])("refuses %s before the database", async (_label, record) => {
    const { port, seen } = fake();
    expect(await port.saveRecord(TOKEN, { assignmentId: ASSIGNMENT, record })).toEqual({
      status: "invalid_input",
    });
    expect(seen).toEqual([]);
  });

  it("compares an imported entry with the incomplete sources too", async () => {
    const other = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const { port, seen } = fake([], [HELD]);
    expect(
      await port.importSource(TOKEN, {
        assignmentId: ASSIGNMENT,
        record: { ...RECORD, id: other },
      }),
    ).toMatchObject({ status: "duplicate" });
    expect(seen).toHaveLength(2);
  });

  it("imports an incomplete candidate under the lock of the list, marked as v5's own", async () => {
    const { port, seen } = fake([], [], [HELD]);
    expect(
      await port.importRecord(TOKEN, { assignmentId: ASSIGNMENT, record: INCOMPLETE }),
    ).toMatchObject({ status: "saved", source: { id: SOURCE, record: INCOMPLETE } });
    expect(seen).toHaveLength(3);
    expect(seen[1]?.sql).toContain("institution.work_source_entries(");
    expect(seen[2]?.sql).toContain("institution.save_work_source_record(");
    expect(seen[2]?.values.at(-1)).toBe(true);
  });

  it("does not save a repeat, and refuses a record v5 does not hold before the database", async () => {
    const other = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const { port, seen } = fake([], [HELD]);
    expect(
      await port.importRecord(TOKEN, {
        assignmentId: ASSIGNMENT,
        record: { ...INCOMPLETE, id: other },
      }),
    ).toEqual({ status: "duplicate", of: SOURCE, by: "title" });
    expect(seen).toHaveLength(2);
    for (const input of [
      { assignmentId: ASSIGNMENT, record: { id: other, type: "book" } },
      { assignmentId: ASSIGNMENT, record: { id: other, type: "dataset", title: "Podaci" } },
      { assignmentId: "zadatak", record: INCOMPLETE },
    ])
      expect(await port.importRecord(TOKEN, input)).toEqual({ status: "invalid_input" });
    expect(seen).toHaveLength(2);
  });

  it("saves an entry of an added type as that type", async () => {
    const thesis = { id: SOURCE, type: "thesis", title: "Izmišljeni rad" };
    const { port, seen } = fake([{ ...HELD, record: thesis }]);
    expect(await port.saveEntry(TOKEN, { assignmentId: ASSIGNMENT, record: thesis })).toMatchObject(
      { status: "saved", source: { record: thesis, hasStyleRule: false } },
    );
    expect(seen[0]?.sql).toContain("institution.save_work_source_entry(");
  });

  it("imports an entry through the list of all types, and refuses an unknown one", async () => {
    const { port, seen } = fake([], [], [HELD]);
    expect(
      await port.importEntry(TOKEN, { assignmentId: ASSIGNMENT, record: INCOMPLETE }),
    ).toMatchObject({ status: "saved", source: { record: INCOMPLETE, hasStyleRule: true } });
    expect(seen[1]?.sql).toContain("institution.work_source_entries(");
    expect(seen[2]?.sql).toContain("institution.save_work_source_entry(");
    for (const input of [
      { assignmentId: ASSIGNMENT, record: { id: SOURCE, type: "film", title: "Film" } },
      { assignmentId: ASSIGNMENT, record: { id: SOURCE, type: "book" } },
      { assignmentId: "zadatak", record: INCOMPLETE },
    ])
      expect(await port.importEntry(TOKEN, input)).toEqual({ status: "invalid_input" });
    expect(seen).toHaveLength(3);
  });

  it("rolls an import back when the saved row is not the candidate", async () => {
    const { port, rolledBack } = fake([], [], []);
    await expect(
      port.importRecord(TOKEN, { assignmentId: ASSIGNMENT, record: INCOMPLETE }),
    ).rejects.toThrow("unconfirmed work source");
    expect(rolledBack()).toBe(1);
  });
});

describe("saveForStudent", () => {
  it("sends the student and the requirement through save_teacher_work_source", async () => {
    const { port, seen } = fake([{ ...ROW, requirement: "required" }]);
    const outcome = await port.saveForStudent(TOKEN, {
      assignmentId: ASSIGNMENT,
      studentId: STUDENT,
      record: RECORD,
      requirement: "required",
      undated: true,
    });
    expect(outcome).toMatchObject({ status: "saved", source: { requirement: "required" } });
    expect(seen[0]?.sql).toContain("institution.save_teacher_work_source(");
    expect(seen[0]?.values).toEqual([
      ASSIGNMENT,
      STUDENT,
      expect.any(String),
      "required",
      null,
      null,
      true,
    ]);
  });

  it("refuses an unknown requirement or student id before the database", async () => {
    const { port, seen } = fake();
    const base = { assignmentId: ASSIGNMENT, studentId: STUDENT, record: RECORD };
    expect(
      await port.saveForStudent(TOKEN, {
        ...base,
        requirement: "optional" as unknown as "required",
      }),
    ).toEqual({ status: "invalid_input" });
    expect(
      await port.saveForStudent(TOKEN, { ...base, studentId: "Student", requirement: "required" }),
    ).toEqual({
      status: "invalid_input",
    });
    expect(seen).toEqual([]);
  });
});

describe("list and remove", () => {
  it("lists the caller's own work with a null student", async () => {
    const { port, seen } = fake([
      ROW,
      {
        ...ROW,
        id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        record: { ...RECORD, id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" },
        requirement: "recommended",
      },
    ]);
    const outcome = await port.list(TOKEN, ASSIGNMENT, null);
    expect(outcome.status === "read" && outcome.sources.map((s) => s.requirement)).toEqual([
      null,
      "recommended",
    ]);
    expect(seen[0]?.values).toEqual([ASSIGNMENT, null]);
  });

  it("throws on a row whose record is not its id's", async () => {
    const { port } = fake([
      { ...ROW, record: { ...RECORD, id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" } },
    ]);
    await expect(port.list(TOKEN, ASSIGNMENT, STUDENT)).rejects.toThrow("invalid work source row");
  });

  it("answers not_found for ids that are no lowercase UUID, without the database", async () => {
    const { port, seen } = fake();
    expect(await port.list(TOKEN, ASSIGNMENT.toUpperCase(), null)).toEqual({ status: "not_found" });
    expect(await port.remove(TOKEN, ASSIGNMENT, "x")).toEqual({ status: "not_found" });
    expect(await port.removeForStudent(TOKEN, ASSIGNMENT, "x", SOURCE)).toEqual({
      status: "not_found",
    });
    expect(seen).toEqual([]);
  });

  it("tells removed from absent and maps refusals", async () => {
    const { port, seen } = fake([{ removed: true }], [{ removed: false }], coded("ZD403"));
    expect(await port.remove(TOKEN, ASSIGNMENT, SOURCE)).toEqual({ status: "removed" });
    expect(await port.removeForStudent(TOKEN, ASSIGNMENT, STUDENT, SOURCE)).toEqual({
      status: "absent",
    });
    expect(await port.remove(TOKEN, ASSIGNMENT, SOURCE)).toEqual({ status: "not_found" });
    expect(seen.map((s) => s.sql)).toEqual([
      expect.stringContaining("institution.delete_work_source("),
      expect.stringContaining("institution.delete_teacher_work_source("),
      expect.stringContaining("institution.delete_work_source("),
    ]);
  });
});
