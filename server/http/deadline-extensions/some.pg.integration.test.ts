// NF-N-SKUPNO-SRV: the extension for hand-picked students (scope some) on a real server over the
// real database (institution.extend_assignment_deadline per student). The teacher of Z1 extends
// for Ana and Dora, each a record of scope one; a student whose deadline in force is already at or
// after dueAt is skipped and reported; a student of another faculty, another teacher, a student
// and an unknown assignment refuse the whole request with 404 and write nothing (C-23); a
// repeated id is 422; the same requestKey answers the same items without writing again, another
// body under it is 409. Only the fixtures of db/main/tests (invented people) are used.
//
// The test database runs every statement in a savepoint of one test transaction, so a refused
// request is shown with the refused student before any other: production rolls the whole
// transaction back (some.test.ts in server/database shows that the refusal ends it).
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import {
  createDatabases,
  createLayers,
  type Running,
  startServer,
  type TeachingRecord,
} from "../index.ts";

import { createDeadlineExtensionRoutesFor } from "./index.ts";

const institution = readFileSync(
  new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url),
  "utf8",
);
const ORIGIN = "https://ductura.example.invalid";
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const NONE = "00000000-0000-4000-8000-00000000ffff";
const KEY = "00000000-0000-4000-8000-0000000000b1";
const KEY2 = "00000000-0000-4000-8000-0000000000b2";

type Item = {
  studentId: string;
  outcome: "extended" | "skipped";
  reason?: string;
  extension?: { scope: string; studentId: string; dueAt: string; reasonId: string };
};

let db: TestDatabase;
let server: Running | undefined;
let base = "";
let recordTeaching = vi.fn<TeachingRecord>();
const recorded = () => recordTeaching.mock.calls.map((call) => call.slice(2));
const DEADLINE_CHANGED = ["deadline_changed", "assignment", Z1];

const withActor: WithActor = async (token, run) => {
  await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
  await db.exec("SET LOCAL ROLE ductus_app");
  try {
    return await run({
      async query<Row>(text: string, values?: readonly unknown[]) {
        const { rows } = await db.query<Row>(text, [...(values ?? [])]);
        return { rows, rowCount: rows.length };
      },
    });
  } finally {
    await db.exec("RESET ROLE");
  }
};

beforeEach(async () => {
  recordTeaching = vi.fn<TeachingRecord>();
  db = await createTestDatabase("main", { authority: true });
  await db.exec(institution);
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createDeadlineExtensionRoutesFor({ withActor }, recordTeaching),
  });
  base = `http://127.0.0.1:${server.port}/api/v1`;
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  await db.close();
});

async function cookieOf(person: string): Promise<string> {
  const { rows } = await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [
    person,
  ]);
  return `__Host-ductus_session=${rows[0]!.token}`;
}
async function idOf(person: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>("SELECT pg_temp.id($1) AS id", [person]);
  return rows[0]!.id;
}
const inDays = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString();

async function some(person: string, assignment: string, body: Record<string, unknown>) {
  const res = await fetch(`${base}/teacher/assignments/${assignment}/deadline-extensions/some`, {
    method: "POST",
    headers: {
      cookie: await cookieOf(person),
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: JSON.stringify({ scope: "some", requestKey: KEY, reasonId: "technical", ...body }),
  });
  return { status: res.status, body: (await res.json()) as { items: Item[]; code?: string } };
}

async function records(): Promise<{ studentId: string | null; dueAt: string }[]> {
  const { rows } = await db.query<{ studentId: string | null; dueAt: Date }>(
    'SELECT student_id AS "studentId", due_at AS "dueAt" FROM institution.deadline_extension ORDER BY seq',
  );
  return rows.map((row) => ({ studentId: row.studentId, dueAt: row.dueAt.toISOString() }));
}

describe("the extension for some students over the real database", () => {
  it("the teacher extends for Ana and Dora, each a record of scope one, in the order sent", async () => {
    const [ana, dora] = [await idOf("ana"), await idOf("dora")];
    const dueAt = inDays(40);
    const made = await some("vesna", Z1, { studentIds: [dora, ana.toUpperCase()], dueAt });
    expect(made.status).toBe(200);
    expect(made.body.items.map((item) => [item.studentId, item.outcome])).toEqual([
      [dora, "extended"],
      [ana, "extended"],
    ]);
    expect(made.body.items[1]?.extension).toMatchObject({
      scope: "one",
      studentId: ana,
      dueAt,
      reasonId: "technical",
    });
    expect(await records()).toEqual([
      { studentId: dora, dueAt },
      { studentId: ana, dueAt },
    ]);
    // KONZ-NASTAVA-SRV: one request is one change of the deadline, not one per student.
    expect(recorded()).toEqual([DEADLINE_CHANGED]);
    expect(recordTeaching.mock.calls[0]?.[0]).toEqual(expect.any(String));
  });

  it("a student whose deadline in force is not earlier is skipped and reported, the others extended", async () => {
    const [ana, dora] = [await idOf("ana"), await idOf("dora")];
    const later = inDays(60);
    expect((await some("vesna", Z1, { studentIds: [ana], dueAt: later })).status).toBe(200);
    const dueAt = inDays(45);
    const made = await some("vesna", Z1, { requestKey: KEY2, studentIds: [dora, ana], dueAt });
    expect(made.status).toBe(200);
    expect(made.body.items).toEqual([
      expect.objectContaining({ studentId: dora, outcome: "extended" }),
      { studentId: ana, outcome: "skipped", reason: "not_later" },
    ]);
    expect(await records()).toEqual([
      { studentId: ana, dueAt: later },
      { studentId: dora, dueAt },
    ]);
    expect(recorded()).toEqual([DEADLINE_CHANGED, DEADLINE_CHANGED]); // two accepted requests
  });

  it("a time not later than the assignment's deadline skips every student and writes nothing", async () => {
    const [ana, dora] = [await idOf("ana"), await idOf("dora")];
    const made = await some("vesna", Z1, { studentIds: [ana, dora], dueAt: inDays(1) });
    expect(made).toEqual({
      status: 200,
      body: {
        items: [
          { studentId: ana, outcome: "skipped", reason: "not_later" },
          { studentId: dora, outcome: "skipped", reason: "not_later" },
        ],
      },
    });
    expect(await records()).toEqual([]);
    // KONZ-NASTAVA-SRV: no due date moved, so no action of teaching.
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("a student of another course refuses the whole request with 404 and writes nothing", async () => {
    const [ana, tomo] = [await idOf("ana"), await idOf("tomo")];
    const refused = await some("vesna", Z1, { studentIds: [tomo, ana], dueAt: inDays(40) });
    expect(refused.status).toBe(404);
    expect(refused.body.code).toBe("not_found");
    expect(await records()).toEqual([]);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("another teacher, a student and an unknown assignment read the same 404", async () => {
    const ana = await idOf("ana");
    for (const [person, assignment] of [
      ["marko", Z1],
      ["dora", Z1],
      ["vesna", NONE],
    ] as const) {
      const refused = await some(person, assignment, { studentIds: [ana], dueAt: inDays(40) });
      expect(refused.status).toBe(404);
    }
    expect(await records()).toEqual([]);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("a repeated id, in any case, is 422 and writes nothing", async () => {
    const ana = await idOf("ana");
    const refused = await some("vesna", Z1, {
      studentIds: [ana, ana.toUpperCase()],
      dueAt: inDays(40),
    });
    expect(refused.status).toBe(422);
    expect(await records()).toEqual([]);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("the same requestKey answers the same items without writing; another body under it is 409", async () => {
    const [ana, dora] = [await idOf("ana"), await idOf("dora")];
    const dueAt = inDays(40);
    const first = await some("vesna", Z1, { studentIds: [ana, dora], dueAt });
    const again = await some("vesna", Z1, { studentIds: [ana.toUpperCase(), dora], dueAt });
    expect(first.status).toBe(200);
    expect(again).toEqual(first);
    expect(await records()).toHaveLength(2);
    // The cached answer of the replay is not a second action.
    expect(recorded()).toEqual([DEADLINE_CHANGED]);
    const other = await some("vesna", Z1, { studentIds: [ana], dueAt });
    expect(other.status).toBe(409);
    expect(await records()).toHaveLength(2);
    expect(recorded()).toEqual([DEADLINE_CHANGED]);
  });
});
