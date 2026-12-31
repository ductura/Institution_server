// 5-M21-SRV: the five late-rule routes on a real server over the real database
// (migrations 20261231040000 and 20261231050000): the teacher of the assignment sets the rule and
// its students read the same words and time; everyone else reads 404 and
// changes nothing (C-23). Only the invented people and assignments of
// db/main/tests are used.
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import {
  createLateRulePort,
  createLateSubmissionPort,
  type WithActor,
} from "../../database/index.ts";

import { createDatabases, createLayers, type Running, startServer } from "../index.ts";
import { createLateRuleRoutes } from "./index.ts";

const institution = readFileSync(
  new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url),
  "utf8",
);
const evidence = readFileSync(
  new URL("../../../db/main/tests/fixtures/evidence-acceptance.inc", import.meta.url),
  "utf8",
).replace(/^\\ir institution\.inc\r?\n/mu, "");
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
    routes: createLateRuleRoutes(createLateRulePort(withActor)),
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
    await fetch(`${base}/teacher/assignments/${assignment}/late-rule`, {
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
    await fetch(`${base}/${scope}/assignments/${assignment}/late-rule`, {
      headers: { cookie: await cookieOf(person) },
    }),
  );

const RULE = {
  lateSubmissionAllowed: true,
  consequence: "Izmišljena posljedica: nastavnik može dati manje bodova.",
};

describe("the late rule over the real database", () => {
  it("a new assignment allows it with no text; the teacher's rule is what the students read", async () => {
    const before = await get("student", "ana", Z1);
    expect(before.body).toEqual({
      lateSubmissionAllowed: true,
      consequence: null,
      setAt: expect.any(String),
    });
    const set = await put("vesna", Z1, RULE);
    expect(set).toEqual({ status: 200, body: { ...RULE, setAt: expect.any(String) } });
    expect(Date.parse(set.body.setAt as string)).toBeGreaterThanOrEqual(
      Date.parse(before.body.setAt as string),
    );
    expect(await get("student", "ana", Z1)).toEqual(set);
    expect(await get("student", "dora", Z1)).toEqual(set);
    expect(await get("teacher", "vesna", Z1)).toEqual(set);
    expect(await put("vesna", Z1, RULE)).toEqual(set); // the same rule keeps its time
  });

  it("the text is stored in NFC without outer blanks; a blank or invisible one is 422", async () => {
    const got = await put("vesna", Z1, { ...RULE, consequence: " \n Izmis\u030cljeno.\t" });
    expect(got.body.consequence).toBe("Izmi\u0161ljeno.");
    for (const consequence of [" \n\t ", "\u200b\u2060"]) {
      expect((await put("vesna", Z1, { ...RULE, consequence })).status).toBe(422);
    }
    expect(await get("student", "ana", Z1)).toEqual(got);
  });

  it("the older boolean route keeps the text and is read here", async () => {
    await put("vesna", Z1, RULE);
    const { rows } = await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [
      "vesna",
    ]);
    await createLateSubmissionPort(withActor).set(rows[0]!.token, Z1, false);
    expect((await get("student", "ana", Z1)).body).toMatchObject({
      ...RULE,
      lateSubmissionAllowed: false,
    });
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
    const got = await put(person, assignment, { ...RULE, lateSubmissionAllowed: false });
    expect([got.status, got.body.code]).toEqual([404, "not_found"]);
    expect((await get("teacher", person, assignment)).status).toBe(404);
    expect((await get("student", "ana", Z1)).body).toMatchObject({
      lateSubmissionAllowed: true,
      consequence: null,
    });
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

describe("the late submissions over the real database", () => {
  const RULED = "2026-09-01T08:00:00.000Z";
  // Ana's submission 1,5 seconds after its deadline; the rule was set before it and changed after.
  const submitLate = async () => {
    await db.exec(evidence);
    await db.exec(`
      SET CONSTRAINTS ALL DEFERRED;
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
      VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('a'));
      INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id,
        document_id, principal_id, revision, content_hash, requested_at, due_at)
      VALUES ('00000000-0000-4000-8000-000000557e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
              'doc-a', pg_temp.id('ana'), 1, pg_temp.h('a'), '2026-09-10T10:00:01.500Z',
              '2026-09-10T10:00:00Z');
      INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id,
        assignment_version, revision, artifact_hash, requested_at, due_at, request_due_at, recorded_at)
      SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision, q.content_hash,
             q.requested_at, q.due_at, q.due_at, q.requested_at + interval '2 seconds'
        FROM evidence.submission_request q
       WHERE q.id = '00000000-0000-4000-8000-000000557e01';
      SET CONSTRAINTS ALL IMMEDIATE;
      RESET ROLE;
      SET LOCAL ROLE ductus_identity;
      INSERT INTO institution.assignment_late_rule_change
        (assignment_id, institution_id, late_submission_allowed, consequence, set_at)
      VALUES (pg_temp.id('z1'), pg_temp.id('fak_a'), true, 'Izmišljena posljedica.', '${RULED}'),
             (pg_temp.id('z1'), pg_temp.id('fak_a'), false, 'Kasnije pravilo.', '2026-09-11T08:00:00Z');
      RESET ROLE;
    `);
  };

  const idOf = async (person: string) =>
    (await db.query<{ id: string }>("SELECT pg_temp.id($1)::text AS id", [person])).rows[0]!.id;
  const own = async (person: string, assignment = Z1) =>
    answerOf(
      await fetch(`${base}/student/assignments/${assignment}/late-submissions`, {
        headers: { cookie: await cookieOf(person) },
      }),
    );
  const ofStudent = async (person: string, student: string, assignment = Z1) =>
    answerOf(
      await fetch(
        `${base}/teacher/assignments/${assignment}/students/${student}/late-submissions`,
        { headers: { cookie: await cookieOf(person) } },
      ),
    );

  it("the student and the teacher read the same: how late, and the rule at that deadline", async () => {
    await submitLate();
    const mine = await own("ana");
    expect(mine).toEqual({
      status: 200,
      body: {
        submissions: [
          {
            submissionId: expect.any(String),
            attempt: 1,
            requestedAt: "2026-09-10T10:00:01.500Z",
            dueAt: "2026-09-10T10:00:00.000Z",
            lateBySeconds: 2,
            rule: {
              lateSubmissionAllowed: true,
              consequence: "Izmišljena posljedica.",
              setAt: RULED,
            },
          },
        ],
      },
    });
    expect(await ofStudent("vesna", await idOf("ana"))).toEqual({
      status: 200,
      body: { withheld: false, ...mine.body },
    });
    expect((await own("dora")).body).toEqual({ submissions: [] });
  });

  it("with the names hidden the teacher learns only that; the late and the punctual look alike", async () => {
    // Names are hidden before anyone submits.
    await db.query("SELECT set_config('app.session_token', token, true) FROM tok WHERE name = $1", [
      "vesna",
    ]);
    await db.exec("SET LOCAL ROLE ductus_app");
    await db.query("SELECT collaboration.set_anonymous_grading($1::uuid, true)", [Z1]);
    await db.exec("RESET ROLE");
    await submitLate();
    const ids = [await idOf("ana"), await idOf("dora")];
    await db.exec("SET LOCAL ROLE ductus_app");
    const { rows } = await db.query<{ ref: string }>(
      "SELECT shown_id::text AS ref FROM collaboration.shown_student_refs($1::uuid, $2::uuid[])",
      [Z1, ids],
    );
    await db.exec("RESET ROLE");
    expect(rows).toHaveLength(2);
    for (const { ref } of rows) {
      expect(ids).not.toContain(ref);
      expect(await ofStudent("vesna", ref)).toEqual({ status: 200, body: { withheld: true } });
    }
    expect(JSON.stringify(await ofStudent("vesna", ids[0]!))).not.toContain("2026-09-10");
    expect((await own("ana")).body.submissions).toHaveLength(1);
  });

  it.each(["marko", "petra", "iva", "ana", "nina", "tomo"])(
    "%s does not read them as the teacher: 404",
    async (person) => {
      await submitLate();
      const got = await ofStudent(person, await idOf("ana"));
      expect([got.status, got.body.code]).toEqual([404, "not_found"]);
    },
  );

  it("nobody outside the assignment reads them as a student: 404", async () => {
    await submitLate();
    for (const person of ["tomo", "boris", "vesna"]) expect((await own(person)).status).toBe(404);
    expect((await own("ana", Z3)).status).toBe(404);
    expect((await ofStudent("vesna", await idOf("tomo"))).status).toBe(404);
  });
});
