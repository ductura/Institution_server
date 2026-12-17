// The teacher import port (NF-A-UVOZ-NASTAVNIKA-SRV) over a fake withActor: the statements and
// parameters, every refusal by SQLSTATE and an answer of the wrong form as unavailable. The port
// never throws. All values are invented.
import { describe, expect, it } from "vitest";

import { createTeacherImports, readTeacherImportRecord } from "./institution-groups.ts";
import type { WithActor } from "./with-actor.ts";

const TOKEN = "izmisljeni-token-admina-0000000000000000001";
const IMPORT = "6e2d3c4b-5a6f-4b7c-8d9e-0f1a2b3c4d51";
const PERSON = "7f3e4d5c-6b7a-4c8d-9e0f-1a2b3c4d5e62";
const ROWS = [
  { identifier: "ana.izmisljena@fakultet.invalid", givenName: "Ana", familyName: "Izmišljena" },
  { identifier: "marko.izmisljeni@fakultet.invalid", givenName: "Marko", familyName: "Izmišljeni" },
];
// The database answers snake_case keys; built from pairs (naming-convention).
const snake = (pairs: [string, unknown][]): Record<string, unknown> => Object.fromEntries(pairs);
const PREVIEW = snake([
  ["import_id", IMPORT],
  ["expires_at", "2026-12-13T10:30:00.000Z"],
  ["statuses", ["new", "name_mismatch"]],
]);
const CONFIRMED = snake([
  ["imported", 2],
  ["already_imported", 1],
  ["already_confirmed", false],
]);
const candidate = (personId: unknown, extra: [string, unknown][] = []) =>
  snake([
    ["identifier", "ana.izmisljena@fakultet.invalid"],
    ["given_name", "Ana"],
    ["family_name", "Izmišljena"],
    ["person_id", personId],
    ...extra,
  ]);
const RECORD = snake([
  ["import_id", IMPORT],
  ["created_at", "2026-12-13T10:00:00.000Z"],
  ["confirmed_at", "2026-12-13T10:05:00.000Z"],
  ["row_count", 3],
  ["imported", 2],
  ["already_imported", 1],
  ["candidates", [candidate(null), candidate(PERSON)]],
]);
const UNCONFIRMED = {
  ...RECORD,
  ...snake([
    ["confirmed_at", null],
    ["imported", null],
    ["already_imported", null],
    ["candidates", []],
  ]),
};

const seen: { text: string; values: readonly unknown[] }[] = [];
const answering =
  (answer: unknown): WithActor =>
  async (_token, fn) =>
    fn({
      query: async (text: string, values: readonly unknown[] = []) => {
        seen.push({ text, values });
        return { rows: [{ answer }] as never[], rowCount: 1 };
      },
    });
const failing =
  (code: string): WithActor =>
  async () => {
    throw Object.assign(new Error("refused"), { code });
  };

describe("createTeacherImports.preview", () => {
  it("calls preview_teacher_import(rows as JSON) and maps the statuses", async () => {
    seen.length = 0;
    expect(await createTeacherImports(answering(PREVIEW)).preview(TOKEN, ROWS)).toEqual({
      status: "previewed",
      importId: IMPORT,
      expiresAt: "2026-12-13T10:30:00.000Z",
      statuses: ["new", "name_mismatch"],
    });
    expect(seen).toEqual([
      {
        text: expect.stringContaining("institution.preview_teacher_import("),
        values: [JSON.stringify(ROWS)],
      },
    ]);
  });

  it("sends only the three cells of a row", async () => {
    seen.length = 0;
    const extra = [{ ...ROWS[0]!, line: 2, problem: null }];
    await createTeacherImports(answering({ ...PREVIEW, statuses: ["new"] })).preview(TOKEN, extra);
    expect(JSON.parse(String(seen[0]?.values[0]))).toEqual([ROWS[0]]);
  });

  it.each([
    ["ZD401", { status: "unauthenticated" }],
    ["ZD403", { status: "forbidden" }],
    ["ZD422", { status: "invalid" }],
    ["ZD404", { status: "unavailable", reason: "database_error" }],
    ["ZD410", { status: "unavailable", reason: "database_error" }],
    ["08006", { status: "unavailable", reason: "database_error" }],
  ])("%s", async (code, outcome) => {
    expect(await createTeacherImports(failing(code)).preview(TOKEN, ROWS)).toEqual(outcome);
  });

  it.each([
    ["a status per row too few", { ...PREVIEW, statuses: ["new"] }],
    ["an unknown status", { ...PREVIEW, statuses: ["new", "maybe"] }],
    ["a key too many", { ...PREVIEW, extra: 1 }],
    ["an id that is no UUID", { ...PREVIEW, ...snake([["import_id", "x"]]) }],
    ["an id in upper case", { ...PREVIEW, ...snake([["import_id", IMPORT.toUpperCase()]]) }],
    ["an expiry in another form", { ...PREVIEW, ...snake([["expires_at", "2026-12-13"]]) }],
    ["no object", null],
  ])("%s is unavailable", async (_, answer) => {
    expect(await createTeacherImports(answering(answer)).preview(TOKEN, ROWS)).toEqual({
      status: "unavailable",
      reason: "teacher_import_preview_malformed",
    });
  });
});

describe("createTeacherImports.confirm", () => {
  it("calls confirm_teacher_import(import) and answers camelCase", async () => {
    seen.length = 0;
    const port = createTeacherImports(
      answering({ ...CONFIRMED, ...snake([["already_confirmed", true]]) }),
    );
    expect(await port.confirm(TOKEN, IMPORT)).toEqual({
      status: "confirmed",
      imported: 2,
      alreadyImported: 1,
      alreadyConfirmed: true,
    });
    expect(seen).toEqual([
      { text: expect.stringContaining("institution.confirm_teacher_import("), values: [IMPORT] },
    ]);
  });

  it.each([
    ["ZD401", { status: "unauthenticated" }],
    ["ZD403", { status: "forbidden" }],
    ["ZD404", { status: "not_found" }],
    ["ZD410", { status: "expired" }],
    ["ZD422", { status: "unavailable", reason: "database_error" }],
    ["08006", { status: "unavailable", reason: "database_error" }],
  ])("%s", async (code, outcome) => {
    expect(await createTeacherImports(failing(code)).confirm(TOKEN, IMPORT)).toEqual(outcome);
  });

  it.each([
    ["a count over 1000", { ...CONFIRMED, imported: 1001 }],
    ["a negative count", { ...CONFIRMED, ...snake([["already_imported", -1]]) }],
    ["a count that is no integer", { ...CONFIRMED, imported: 0.5 }],
    ["a flag that is no boolean", { ...CONFIRMED, ...snake([["already_confirmed", "false"]]) }],
    ["a key too many", { ...CONFIRMED, extra: 1 }],
    [
      "a key missing",
      snake([
        ["imported", 1],
        ["already_imported", 0],
      ]),
    ],
  ])("%s is unavailable", async (_, answer) => {
    expect(await createTeacherImports(answering(answer)).confirm(TOKEN, IMPORT)).toEqual({
      status: "unavailable",
      reason: "teacher_import_confirm_malformed",
    });
  });
});

describe("createTeacherImports.read", () => {
  it("calls teacher_import(import) and maps the record with its candidates", async () => {
    seen.length = 0;
    expect(await createTeacherImports(answering(RECORD)).read(TOKEN, IMPORT)).toEqual({
      status: "read",
      importId: IMPORT,
      createdAt: "2026-12-13T10:00:00.000Z",
      rowCount: 3,
      confirmedAt: "2026-12-13T10:05:00.000Z",
      imported: 2,
      alreadyImported: 1,
      candidates: [
        {
          identifier: "ana.izmisljena@fakultet.invalid",
          givenName: "Ana",
          familyName: "Izmišljena",
          personId: null,
        },
        {
          identifier: "ana.izmisljena@fakultet.invalid",
          givenName: "Ana",
          familyName: "Izmišljena",
          personId: PERSON,
        },
      ],
    });
    expect(seen).toEqual([
      { text: expect.stringContaining("institution.teacher_import("), values: [IMPORT] },
    ]);
  });

  it("reads an import that is not confirmed: no counts, no candidates", async () => {
    expect(await createTeacherImports(answering(UNCONFIRMED)).read(TOKEN, IMPORT)).toEqual({
      status: "read",
      importId: IMPORT,
      createdAt: "2026-12-13T10:00:00.000Z",
      rowCount: 3,
      confirmedAt: null,
      imported: null,
      alreadyImported: null,
      candidates: [],
    });
  });

  it.each([
    ["ZD401", { status: "unauthenticated" }],
    ["ZD403", { status: "forbidden" }],
    ["ZD404", { status: "not_found" }],
    ["ZD410", { status: "unavailable", reason: "database_error" }],
    ["ZD422", { status: "unavailable", reason: "database_error" }],
  ])("%s", async (code, outcome) => {
    expect(await createTeacherImports(failing(code)).read(TOKEN, IMPORT)).toEqual(outcome);
  });

  it.each([
    [
      "counts while not confirmed",
      {
        ...UNCONFIRMED,
        ...snake([
          ["imported", 1],
          ["already_imported", 0],
        ]),
      },
    ],
    ["no counts while confirmed", { ...RECORD, imported: null }],
    ["more candidates than imported", { ...RECORD, imported: 1 }],
    ["a candidate before the confirmation", { ...UNCONFIRMED, candidates: [candidate(null)] }],
    [
      "a candidate with a key too many",
      {
        ...RECORD,
        candidates: [candidate(null, [["oib", "x"]]), candidate(null)],
      },
    ],
    ["a person that is no UUID", { ...RECORD, candidates: [candidate("x"), candidate(null)] }],
    ["a person in upper case", { ...RECORD, candidates: [candidate(PERSON.toUpperCase())] }],
    ["a row count over 1000", { ...RECORD, ...snake([["row_count", 1001]]) }],
    ["a creation in another form", { ...RECORD, ...snake([["created_at", "2026-12-13"]]) }],
    ["a key too many", { ...RECORD, extra: 1 }],
    ["no object", "x"],
  ])("%s is unavailable", async (_, answer) => {
    expect(await createTeacherImports(answering(answer)).read(TOKEN, IMPORT)).toEqual({
      status: "unavailable",
      reason: "teacher_import_read_malformed",
    });
  });
});

describe("readTeacherImportRecord", () => {
  it("is null for a value of another form and the record otherwise", () => {
    expect(readTeacherImportRecord(null)).toBeNull();
    expect(readTeacherImportRecord(RECORD)).toMatchObject({ importId: IMPORT, imported: 2 });
  });
});
