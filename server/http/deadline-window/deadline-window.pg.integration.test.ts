// OC-308: the three deadline-window routes on a real server over the real
// database (migration 20270102270000): the teacher of the assignment gives
// everyone the same window and its students read it; everyone else reads 404
// and changes nothing (C-23). Only the invented people and assignments of
// db/main/tests are used.
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { createDeadlineWindowPort, type WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, type Running, startServer } from "../index.ts";
import { createDeadlineWindowRoutes } from "./index.ts";

const institution = readFileSync(
  new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url),
  "utf8",
);
const ORIGIN = "https://ductura.example.invalid";
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const Z3 = "00000000-0000-4000-8000-0000000000a3";

let db: TestDatabase;
let server: Running | undefined;
let base = "";

// Fixture writes and reads share the rollback-only test transaction.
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
  db = await createTestDatabase("main", { authority: true });
  await db.exec(institution);
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createDeadlineWindowRoutes(createDeadlineWindowPort(withActor)),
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

type Answer = { status: number; body: Record<string, unknown> };
const answerOf = async (res: Response): Promise<Answer> => ({
  status: res.status,
  body: (await res.json()) as Record<string, unknown>,
});

const put = async (person: string, assignment: string, windowHours: unknown): Promise<Answer> =>
  answerOf(
    await fetch(`${base}/teacher/assignments/${assignment}/deadline-window`, {
      method: "PUT",
      headers: {
        cookie: await cookieOf(person),
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify({ windowHours }),
    }),
  );
const get = async (scope: string, person: string, assignment: string): Promise<Answer> =>
  answerOf(
    await fetch(`${base}/${scope}/assignments/${assignment}/deadline-window`, {
      headers: { cookie: await cookieOf(person) },
    }),
  );

/** A new version of Z1 that opens and is due this many hours from now. */
const move = async (version: number, opens: number, due: number): Promise<void> => {
  await db.exec("SET LOCAL ROLE ductus_identity");
  await db.query(
    `INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type,
       opens_at, due_at, ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
     VALUES ($1::uuid, $2::integer, 'Z1', 'Upute za izmišljeni zadatak.', 'essay',
       date_trunc('second', now()) + make_interval(hours => $3::integer),
       date_trunc('second', now()) + make_interval(hours => $4::integer),
       'partially_allowed', '{proofreading}', 'extended', true, pg_temp.id('vesna'))`,
    [Z1, version, opens, due],
  );
  await db.query(
    "UPDATE institution.assignment SET current_version = $2::integer WHERE id = $1::uuid",
    [Z1, version],
  );
  await db.exec("RESET ROLE");
};
const closesIn = (body: Record<string, unknown>) =>
  (Date.parse(body.closesAt as string) - Date.parse(body.dueAt as string)) / 3_600_000;

describe("the window after the deadline over the real database", () => {
  it("none at first; what the teacher gives is what every student reads", async () => {
    await move(3, 24, 72);
    const none = { windowHours: null, dueAt: expect.any(String), closesAt: null, setAt: null };
    expect(await get("teacher", "vesna", Z1)).toEqual({ status: 200, body: none });
    expect(await get("student", "ana", Z1)).toEqual({ status: 200, body: none });
    const set = await put("vesna", Z1, 24);
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ windowHours: 24, setAt: expect.any(String) });
    expect(closesIn(set.body)).toBe(24);
    expect(await get("teacher", "vesna", Z1)).toEqual(set);
    expect(await get("student", "ana", Z1)).toEqual(set);
    expect(await get("student", "dora", Z1)).toEqual(set);
    expect(await put("vesna", Z1, 24)).toEqual(set); // the same window keeps its time
  });

  it("once the assignment is open the window is only lengthened, after the deadline kept", async () => {
    await move(3, 24, 72);
    expect((await put("vesna", Z1, 48)).status).toBe(200);
    expect((await put("vesna", Z1, 24)).status).toBe(200);
    await move(4, -24, 72);
    for (const hours of [12, null]) {
      const got = await put("vesna", Z1, hours);
      expect([got.status, got.body.code]).toEqual([409, "conflict"]);
    }
    expect((await put("vesna", Z1, 36)).status).toBe(200);
    await move(5, -48, -1);
    expect((await put("vesna", Z1, 72)).status).toBe(409);
    expect((await get("student", "ana", Z1)).body.windowHours).toBe(36);
  });

  it.each([
    ["marko", Z1],
    ["petra", Z1],
    ["iva", Z1],
    ["ana", Z1],
    ["nina", Z1],
    ["vesna", Z3],
    ["vesna", "00000000-0000-4000-8000-0000000000ff"],
  ])("%s neither sets nor reads as the teacher %s: 404", async (person, assignment) => {
    await move(3, 24, 72);
    const got = await put(person, assignment, 24);
    expect([got.status, got.body.code]).toEqual([404, "not_found"]);
    expect((await get("teacher", person, assignment)).status).toBe(404);
    expect((await get("student", "ana", Z1)).body.windowHours).toBeNull();
  });

  it.each([
    ["tomo", Z1],
    ["boris", Z1],
    ["vesna", Z1],
    ["ana", Z3],
  ])("%s does not read %s as a student: 404", async (person, assignment) => {
    const got = await get("student", person, assignment);
    expect([got.status, got.body.code]).toEqual([404, "not_found"]);
  });
});
