// ED-NOV-16-SRV: the three source-rule routes on a real server over the real database
// (migration 20261231060000): the teacher of the assignment sets the rule and
// its students read the same words and time; everyone else reads 404 and
// changes nothing (C-23). Only the invented people and assignments of
// db/main/tests are used.
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { createSourceRulePort, type WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, type Running, startServer } from "../index.ts";
import { createSourceRuleRoutes } from "./index.ts";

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
    routes: createSourceRuleRoutes(createSourceRulePort(withActor)),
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

const put = async (person: string, assignment: string, rule: unknown): Promise<Answer> =>
  answerOf(
    await fetch(`${base}/teacher/assignments/${assignment}/source-rule`, {
      method: "PUT",
      headers: {
        cookie: await cookieOf(person),
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify(rule),
    }),
  );
const get = async (scope: string, person: string, assignment: string): Promise<Answer> =>
  answerOf(
    await fetch(`${base}/${scope}/assignments/${assignment}/source-rule`, {
      headers: { cookie: await cookieOf(person) },
    }),
  );

const RULE = { allowedTypes: ["book", "article"], note: "Izmišljeno: samo recenzirani izvori." };
const NONE = { allowedTypes: [], note: null, setAt: null };

describe("the source rule over the real database", () => {
  it("a new assignment allows every type; the teacher's rule is what the students read", async () => {
    expect((await get("student", "ana", Z1)).body).toEqual(NONE);
    const set = await put("vesna", Z1, { ...RULE, allowedTypes: ["article", "book"] });
    expect(set).toEqual({ status: 200, body: { ...RULE, setAt: expect.any(String) } });
    expect(await get("student", "ana", Z1)).toEqual(set);
    expect(await get("student", "dora", Z1)).toEqual(set);
    expect(await get("teacher", "vesna", Z1)).toEqual(set);
    expect(await put("vesna", Z1, RULE)).toEqual(set); // the same rule keeps its time
    const all = await put("vesna", Z1, { allowedTypes: [], note: null });
    expect(all.body).toEqual({ ...NONE, setAt: expect.any(String) });
    expect(await get("student", "ana", Z1)).toEqual(all);
  });

  it("the note is stored in NFC without outer blanks; a blank or invisible one is 422", async () => {
    const got = await put("vesna", Z1, { ...RULE, note: " \n Izmis\u030cljeno.\t" });
    expect(got.body.note).toBe("Izmi\u0161ljeno.");
    for (const note of [" \n\t ", "\u200b\u2060"]) {
      expect((await put("vesna", Z1, { ...RULE, note })).status).toBe(422);
    }
    expect(await get("student", "ana", Z1)).toEqual(got);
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
    const got = await put(person, assignment, RULE);
    expect([got.status, got.body.code]).toEqual([404, "not_found"]);
    expect((await get("teacher", person, assignment)).status).toBe(404);
    expect((await get("student", "ana", Z1)).body).toEqual(NONE);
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
