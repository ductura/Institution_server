// OC-225, OC-226 and OC-309: the five routes over the real database (migration 20270102260000).
// OC-226: a student never reads an unconfirmed text; OC-309: a plain text with other criteria or
// with points is refused, and the rubric and its points stay as they were. Only the invented
// people and assignments of db/main/tests are used; who else may not is in 603-*.sql.
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, type Running, startServer } from "../index.ts";
import { createRubricVariantRoutesFor } from "./index.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`../../../db/main/tests/fixtures/${name}`, import.meta.url), "utf8");
const institution = fixture("institution.inc");
const evidence = fixture("evidence-acceptance.inc").replace(/^\\ir institution\.inc\r?\n/mu, "");
const ORIGIN = "https://ductura.example.invalid";
const Z1 = "00000000-0000-4000-8000-0000000000a1";

let db: TestDatabase;
let server: Running | undefined;
let base = "";

// An accepted write records activity after its answer, on the one connection of the test: one at a time.
let last: Promise<unknown> = Promise.resolve();
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const turn = last.then(run);
  last = turn.catch(() => undefined);
  return turn;
}
/** One statement or more as the application role, in the session of `token`. */
const asApp = <T>(token: string, run: () => Promise<T>): Promise<T> =>
  inTurn(async () => {
    await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
    await db.exec("SET LOCAL ROLE ductus_app");
    try {
      return await run();
    } finally {
      await db.exec("RESET ROLE");
    }
  });
// Fixture writes and reads share the rollback-only test transaction.
const withActor: WithActor = (token, run) =>
  asApp(token ?? "", () =>
    run({
      async query<Row>(text: string, values?: readonly unknown[]) {
        const { rows } = await db.query<Row>(text, [...(values ?? [])]);
        return { rows, rowCount: rows.length };
      },
    }),
  );

beforeEach(async () => {
  db = await createTestDatabase("main", { authority: true });
  await db.exec(institution);
  await db.exec(evidence);
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createRubricVariantRoutesFor({ withActor }),
  });
  base = `http://127.0.0.1:${server.port}/api/v1`;
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  await last;
  await db.close();
});

const tokenOf = (person: string): Promise<string> =>
  inTurn(async () => {
    const { rows } = await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [
      person,
    ]);
    return rows[0]!.token;
  });
type Answer = { status: number; body: Record<string, unknown> };
async function ask(person: string, path: string, body?: unknown, method = "PUT"): Promise<Answer> {
  const cookie = `__Host-ductus_session=${await tokenOf(person)}`;
  const res = await fetch(`${base}/${path}`, {
    ...(body === undefined
      ? { headers: { cookie } }
      : {
          method,
          headers: {
            cookie,
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
const TEACHER = `teacher/assignments/${Z1}/rubric`;
const STUDENT = `student/assignments/${Z1}/rubric/variants`;
const words = (word: string, ...ids: string[]) =>
  ids.map((id) => ({
    id,
    title: `${word} ${id}`,
    levels: [1, 2, 3].map((n) => ({ label: `${word} ${n}`, descriptor: n === 1 ? word : "" })),
  }));
const plain = (criteria: unknown, expectedRevision = 0) => ({
  language: "hr",
  plain: true,
  rubricVersion: 1,
  expectedRevision,
  criteria,
});
/** The rubric of the teacher, with points. */
const publish = async (expected: number, word: string) => {
  const token = await tokenOf("vesna");
  await asApp(token, () =>
    db.query("SELECT app.publish_scaled_assignment_rubric($1::uuid, $2, $3::jsonb, $4::jsonb)", [
      Z1,
      expected,
      JSON.stringify(words(word, "a", "b")),
      JSON.stringify([{ id: "a", weight: 40, points: [0, 1, 2] }]),
    ]),
  );
};
const rubrics = () =>
  inTurn(
    async () =>
      (await db.query("SELECT version, criteria, scale FROM institution.assignment_rubric_version"))
        .rows,
  );

describe("the variants of a rubric over the real database", () => {
  beforeEach(async () => {
    await publish(0, "Stručno");
    expect((await ask("vesna", `${TEACHER}/language`, { language: "hr" })).status).toBe(200);
  });

  it("a student reads a text only after it is confirmed, and not after the rubric changed", async () => {
    const before = await rubrics();
    const criteria = words("Jednostavno", "a", "b");
    const empty = { version: 1, authoritativeLanguage: "hr", variants: [] };
    const draft = {
      language: "hr",
      plain: true,
      criteria,
      revision: 1,
      rubricVersion: 1,
      confirmedAt: null,
    };
    expect(await ask("vesna", `${TEACHER}/variants`, plain(criteria))).toEqual({
      status: 200,
      body: { ...empty, variants: [draft] },
    });
    expect(await ask("ana", STUDENT)).toEqual({ status: 200, body: empty });

    const confirm = { language: "hr", plain: true, revision: 1 };
    const confirmed = await ask("vesna", `${TEACHER}/variants/confirmation`, confirm, "POST");
    expect(confirmed.body).toEqual({
      ...empty,
      variants: [{ ...draft, confirmedAt: expect.any(String) }],
    });
    expect(await ask("vesna", `${TEACHER}/variants/confirmation`, confirm, "POST")).toEqual(
      confirmed,
    );
    expect((await ask("ana", STUDENT)).body).toEqual({
      ...empty,
      variants: [{ language: "hr", plain: true, criteria }],
    });
    expect(await rubrics()).toEqual(before);

    await publish(1, "Novo");
    expect((await ask("ana", STUDENT)).body).toEqual({ ...empty, version: 2 });
    expect((await ask("vesna", `${TEACHER}/variants`)).body).toEqual({
      ...confirmed.body,
      version: 2,
    });
  });

  it.each([
    ["another criterion", words("J", "a", "c")],
    ["a criterion less", words("J", "a")],
    ["points", words("J", "a", "b").map((c) => ({ ...c, points: [0, 1, 2] }))],
  ])("refuses a text with %s: 422", async (_what, criteria) => {
    expect((await ask("vesna", `${TEACHER}/variants`, plain(criteria))).status).toBe(422);
    expect((await ask("vesna", `${TEACHER}/variants`)).body.variants).toEqual([]);
  });

  it("refuses a stale revision with 409 and everyone else with 404", async () => {
    const text = words("J", "a", "b");
    expect((await ask("vesna", `${TEACHER}/variants`, plain(text, 1))).status).toBe(409);
    for (const person of ["ana", "marko", "petra", "iva"]) {
      expect((await ask(person, `${TEACHER}/variants`, plain(text))).status).toBe(404);
      expect((await ask(person, `${TEACHER}/variants`)).status).toBe(404);
    }
    for (const person of ["vesna", "tomo", "boris"]) {
      expect((await ask(person, STUDENT)).status).toBe(404);
    }
  });
});
