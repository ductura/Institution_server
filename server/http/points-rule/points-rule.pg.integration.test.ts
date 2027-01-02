// OC-9 and OC-45: the four points-rule routes on a real server over the real database
// (migration 20270102250000): the teacher switches both on, a student reads the late rule
// before submitting, and the teacher of a work reads the sum of the own marks with the
// account of a late submission under the rule of its deadline. Everyone else reads 404
// (C-23). Only the invented people, assignments and works of db/main/tests are used.
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { createPointsRulePort, type WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, type Running, startServer } from "../index.ts";
import { createPointsRuleRoutes } from "./index.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`../../../db/main/tests/fixtures/${name}`, import.meta.url), "utf8");
const institution = fixture("institution.inc");
const evidence = fixture("evidence-acceptance.inc").replace(/^\\ir institution\.inc\r?\n/mu, "");
const ORIGIN = "https://ductura.example.invalid";
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const Z3 = "00000000-0000-4000-8000-0000000000a3";
const OFF = { sumPoints: false, lateDeduction: null, lateDeductionSetAt: null };
const ON = { sumPoints: true, lateDeduction: { kind: "per_day", percent: 10 } };

let db: TestDatabase;
let server: Running | undefined;
let base = "";

/** One statement or more as the application role, in the session of `token`. */
async function asApp<T>(token: string, run: () => Promise<T>): Promise<T> {
  await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
  await db.exec("SET LOCAL ROLE ductus_app");
  try {
    return await run();
  } finally {
    await db.exec("RESET ROLE");
  }
}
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
    routes: createPointsRuleRoutes(createPointsRulePort(withActor)),
  });
  base = `http://127.0.0.1:${server.port}/api/v1`;
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  await db.close();
});

const tokenOf = async (person: string): Promise<string> =>
  (await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [person])).rows[0]!
    .token;
type Answer = { status: number; body: Record<string, unknown> };
async function ask(person: string, path: string, body?: unknown): Promise<Answer> {
  const cookie = `__Host-ductus_session=${await tokenOf(person)}`;
  const res = await fetch(base + path, {
    ...(body === undefined
      ? { headers: { cookie } }
      : {
          method: "PUT",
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
const ruleAt = (scope: string, assignment: string) =>
  `/${scope}/assignments/${assignment}/points-rule`;
const WORK = "/teacher/works/doc-a/points";

describe("the two settings over the real database", () => {
  it("both are off at first; the student reads the late rule and nothing of the sum", async () => {
    expect(await ask("vesna", ruleAt("teacher", Z1))).toEqual({ status: 200, body: OFF });
    const set = await ask("vesna", ruleAt("teacher", Z1), ON);
    expect(set).toEqual({ status: 200, body: { ...ON, lateDeductionSetAt: expect.any(String) } });
    expect(await ask("vesna", ruleAt("teacher", Z1))).toEqual(set);
    expect(await ask("ana", ruleAt("student", Z1))).toEqual({
      status: 200,
      body: { lateDeduction: ON.lateDeduction, lateDeductionSetAt: set.body.lateDeductionSetAt },
    });
    // The same settings, and the sum alone, keep the time of the late rule.
    expect(await ask("vesna", ruleAt("teacher", Z1), ON)).toEqual(set);
    expect((await ask("vesna", ruleAt("teacher", Z1), { ...ON, sumPoints: false })).body).toEqual({
      ...set.body,
      sumPoints: false,
    });
  });

  it("a threshold is stored with its hours, and both can be switched off again", async () => {
    const late = { kind: "threshold", afterHours: 0, percent: 100 };
    const value = { sumPoints: false, lateDeduction: late };
    expect((await ask("vesna", ruleAt("teacher", Z1), value)).body).toMatchObject(value);
    const off = { sumPoints: false, lateDeduction: null };
    expect((await ask("vesna", ruleAt("teacher", Z1), off)).body).toMatchObject(off);
    expect((await ask("ana", ruleAt("student", Z1))).body.lateDeduction).toBeNull();
  });

  it.each([
    ["marko", Z1],
    ["petra", Z1],
    ["iva", Z1],
    ["ana", Z1],
    ["nina", Z1],
    ["vesna", Z3],
    ["vesna", "00000000-0000-4000-8000-0000000000ff"],
  ])("%s neither sets nor reads %s as its teacher: 404", async (person, assignment) => {
    expect((await ask(person, ruleAt("teacher", assignment), ON)).status).toBe(404);
    expect((await ask(person, ruleAt("teacher", assignment))).status).toBe(404);
    expect((await ask("vesna", ruleAt("teacher", Z1))).body).toEqual(OFF);
  });

  it.each([
    ["tomo", Z1],
    ["boris", Z1],
    ["vesna", Z1],
    ["ana", Z3],
  ])("%s does not read %s as a student: 404", async (person, assignment) => {
    expect((await ask(person, ruleAt("student", assignment))).status).toBe(404);
  });
});

describe("the account of one work over the real database", () => {
  const RULED = "2026-09-01T08:00:00.000Z";
  /** A rubric of two criteria with points and one of words; the teacher marks one or both. */
  async function rubric(marks: Record<string, number>): Promise<void> {
    const level = (label: string) => ({ label, descriptor: "" });
    const criteria = ["a", "b", "c"].map((id) => ({
      id,
      title: `Izmišljeni kriterij ${id}`,
      levels: [level("Niska"), level("Srednja"), level("Visoka")],
    }));
    const scale = [
      { id: "a", weight: 40, points: [0, 2.5, 5] },
      { id: "b", weight: 60, points: [0, 5, 10] },
    ];
    await asApp(await tokenOf("vesna"), async () => {
      await db.query(
        "SELECT * FROM app.publish_scaled_assignment_rubric($1::uuid, 0, $2::jsonb, $3::jsonb)",
        [Z1, JSON.stringify(criteria), JSON.stringify(scale)],
      );
      for (const [id, mark] of Object.entries(marks)) {
        await db.query(
          "SELECT * FROM collaboration.save_work_rubric_mark('doc-a', $1, $2::smallint, NULL)",
          [id, mark],
        );
      }
    });
  }
  // Ana's submission 25 hours after its deadline; a milder rule was set before it, a harder one after.
  const submitLate = () =>
    db.exec(`
      SET CONSTRAINTS ALL DEFERRED;
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
      VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('a'));
      INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id,
        document_id, principal_id, revision, content_hash, requested_at, due_at)
      VALUES ('00000000-0000-4000-8000-000000602e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
              'doc-a', pg_temp.id('ana'), 1, pg_temp.h('a'), '2026-09-11T11:00:00Z', '2026-09-10T10:00:00Z');
      INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id,
        assignment_version, revision, artifact_hash, requested_at, due_at, request_due_at, recorded_at)
      SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision, q.content_hash,
             q.requested_at, q.due_at, q.due_at, q.requested_at + interval '2 seconds'
        FROM evidence.submission_request q
       WHERE q.id = '00000000-0000-4000-8000-000000602e01';
      SET CONSTRAINTS ALL IMMEDIATE;
      RESET ROLE;
      SET LOCAL ROLE ductus_identity;
      INSERT INTO institution.assignment_points_rule_change
        (assignment_id, institution_id, sum_points, late_deduction_kind, late_deduction_percent,
         late_deduction_after_hours, late_deduction_set_at, set_at)
      VALUES (pg_temp.id('z1'), pg_temp.id('fak_a'), true, 'per_day', 10, NULL, '${RULED}', '${RULED}'),
             (pg_temp.id('z1'), pg_temp.id('fak_a'), true, 'threshold', 100, 0, '2026-09-11T08:00:00Z', '2026-09-11T08:00:00Z');
      RESET ROLE;
    `);
  const LATE = {
    submissionId: expect.any(String) as unknown,
    attempt: 1,
    requestedAt: "2026-09-11T11:00:00.000Z",
    dueAt: "2026-09-10T10:00:00.000Z",
    lateBySeconds: 90_000,
    rule: { deduction: { kind: "per_day", percent: 10 }, setAt: RULED },
  };

  it("off, nothing is added and the marks are not given", async () => {
    await rubric({ a: 1, b: 2 });
    expect(await ask("vesna", WORK)).toEqual({
      status: 200,
      body: { sum: null, late: { withheld: false, submissions: [] } },
    });
  });

  it("on, a late work has the sum and two days of the rule that stood at its deadline", async () => {
    await rubric({ a: 1, b: 2 });
    await submitLate();
    expect(await ask("vesna", WORK)).toEqual({
      status: 200,
      body: {
        sum: { rubricVersion: 1, points: 12.5, max: 15, missing: [], unscored: ["c"] },
        late: {
          withheld: false,
          submissions: [{ ...LATE, proposal: { percent: 20, points: 12.5, pointsAfter: 10 } }],
        },
      },
    });
    // An account only: no grade was written by it.
    const { rows } = await db.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM collaboration.work_grade",
    );
    expect(rows[0]!.n).toBe("0");
  });

  it("while a criterion waits for its mark the percent is given, the points are not", async () => {
    await rubric({ a: 1 });
    await submitLate();
    expect((await ask("vesna", WORK)).body).toEqual({
      sum: { rubricVersion: 1, points: 2.5, max: 15, missing: ["b"], unscored: ["c"] },
      late: {
        withheld: false,
        submissions: [{ ...LATE, proposal: { percent: 20, points: null, pointsAfter: null } }],
      },
    });
  });

  it("with the names hidden the teacher reads the sum and not whether anything was late", async () => {
    await asApp(await tokenOf("vesna"), () =>
      db.query("SELECT collaboration.set_anonymous_grading($1::uuid, true)", [Z1]),
    );
    await rubric({ a: 1, b: 2 });
    await submitLate();
    const { rows } = await asApp(await tokenOf("vesna"), () =>
      db.query<{ ref: string }>(
        "SELECT shown_id AS ref FROM collaboration.shown_work_refs(ARRAY['doc-a'])",
      ),
    );
    const ref = rows[0]!.ref;
    expect(ref).not.toBe("doc-a");
    const got = await ask("vesna", `/teacher/works/${encodeURIComponent(ref)}/points`);
    expect(got.body).toMatchObject({ sum: { points: 12.5 }, late: { withheld: true } });
    expect(JSON.stringify(got)).not.toContain("2026-09");
    expect((await ask("vesna", WORK)).status).toBe(404);
  });

  it.each(["ana", "dora", "marko", "petra", "iva", "nina", "tomo"])(
    "%s does not read it: 404",
    async (person) => {
      await rubric({ a: 1, b: 2 });
      await submitLate();
      expect((await ask(person, WORK)).status).toBe(404);
    },
  );
});
