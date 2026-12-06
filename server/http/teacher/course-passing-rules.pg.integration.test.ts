// KOL-SRV-PRAVILA acceptance over HTTP on the real functions in PostgreSQL (migration
// 20261221750000): (1) a member of the teaching team enters the rules and the student reads exactly
// them on the course page; (2) the same rules again change nothing, not even when they were
// entered; (3) the holder changes them and is recorded as holder; (4) the rules the database
// refuses are 422 and change nothing; (5) a student, a teacher of another course and an
// administrator get 403, another institution and an unknown course 404, no session 401; (6) empty
// rules remove the rules; (7) a text with an escaped NUL or a lone surrogate, which PostgreSQL
// refuses in jsonb, is 422 over HTTP and in the port, never 503; a teacher of only a seminar group
// of the course is 403 like everyone else. Every person, course and text is invented; the people and K1 to K3 are
// those of the shared pgTAP fixture.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import {
  createCoursePassingRulesPort,
  type PassingRulesInput,
  type WithActor,
} from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";
import { createStudentCoursePageRouteFor } from "../student/index.ts";

import { createTeacherCoursePassingRulesRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "A"; // teacher of K1
const MARKO = "B"; // teacher of K2
const IVA = "C"; // administrator of fak-a
const ANA = "D"; // student in K1
const PETRA = "I"; // teacher of K3 of fak-b
const K1 = "00000000-0000-4000-8000-0000000000c1";
const K3 = "00000000-0000-4000-8000-0000000000c3";
const FAK_A = "00000000-0000-4000-8000-00000000000a";
const VESNA_ID = "00000000-0000-4000-8000-000000000101";
const MARKO_ID = "00000000-0000-4000-8000-000000000102";
const GROUP = "00000000-0000-4000-8000-000000324c01";
const IVA_ID = "00000000-0000-4000-8000-000000000103";

const EMPTY = {
  elements: [],
  passThreshold: null,
  passThresholdUnit: null,
  signatureCondition: null,
  examCondition: null,
  partialValidity: null,
  gradeScale: [],
};
const RULES = {
  ...EMPTY,
  elements: [
    {
      name: "Kolokvij 1",
      points: 40,
      sharePercent: 40,
      threshold: 20,
      thresholdUnit: "points",
      week: 8,
      date: "2026-11-20",
    },
    {
      name: "Završni ispit",
      points: 60,
      sharePercent: 60,
      threshold: null,
      thresholdUnit: null,
      week: null,
      date: null,
    },
  ],
  passThreshold: 50,
  passThresholdUnit: "points",
  signatureCondition: "Prisutnost na 70 % nastave.",
  gradeScale: [
    { grade: "2", minPoints: 50 },
    { grade: "5", minPoints: 90 },
    { grade: "1", minPoints: null },
  ],
};
const READ_BACK = {
  elements: [
    {
      name: "Kolokvij 1",
      points: 40,
      sharePercent: 40,
      threshold: { value: 20, unit: "points" },
      week: 8,
      date: "2026-11-20",
    },
    {
      name: "Završni ispit",
      points: 60,
      sharePercent: 60,
      threshold: null,
      week: null,
      date: null,
    },
  ],
  passThreshold: { value: 50, unit: "points" },
  signatureCondition: "Prisutnost na 70 % nastave.",
  examCondition: null,
  partialValidity: null,
  gradeScale: [
    { grade: "5", minPoints: 90 },
    { grade: "2", minPoints: 50 },
    { grade: "1", minPoints: null },
  ],
};

it("only the holder and the team of a course enter its rules, and the student reads them", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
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
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        ...createTeacherCoursePassingRulesRoutesFor({ withActor }),
        createStudentCoursePageRouteFor({ withActor }),
      ],
    });
    const base = `http://127.0.0.1:${server.port}/api/v1`;
    const cookie = (actor: string | null): Record<string, string> =>
      actor === null ? {} : { cookie: `__Host-ductus_session=${actor.repeat(43)}` };
    const get = async (actor: string | null, course: string) => {
      const got = await fetch(`${base}/teacher/courses/${course}/passing-rules`, {
        headers: { "sec-fetch-site": "same-origin", ...cookie(actor) },
      });
      return { status: got.status, body: (await got.json()) as Record<string, unknown> };
    };
    const put = async (actor: string | null, course: string, rules: unknown) => {
      const got = await fetch(`${base}/teacher/courses/${course}/passing-rules`, {
        method: "PUT",
        headers: {
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          ...cookie(actor),
        },
        body: JSON.stringify(rules),
      });
      return { status: got.status, body: (await got.json()) as Record<string, unknown> };
    };
    const studentPage = async () => {
      const got = await fetch(`${base}/student/courses/${K1}`, { headers: cookie(ANA) });
      return ((await got.json()) as { passingRules: unknown }).passingRules;
    };

    // (1) No rules yet; Vesna, of the team of K1, enters them; Ana reads exactly them.
    expect(await get(VESNA, K1)).toEqual({
      status: 200,
      body: { courseId: K1, passingRules: null },
    });
    const first = await put(VESNA, K1, RULES);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({
      courseId: K1,
      passingRules: { ...READ_BACK, enteredByRole: "teacher", enteredAt: expect.any(String) },
    });
    expect((await get(VESNA, K1)).body).toEqual(first.body);
    expect(await studentPage()).toEqual((first.body as { passingRules: unknown }).passingRules);

    // (2) The same rules again: nothing changes, not even when they were entered.
    await db.exec(
      `UPDATE institution.course_assessment SET entered_at = '2026-12-01 09:30:00+00' WHERE course_id = '${K1}'`,
    );
    const again = await put(VESNA, K1, RULES);
    expect(again.status).toBe(200);
    expect(again.body.passingRules).toMatchObject({
      enteredByRole: "teacher",
      enteredAt: "2026-12-01T09:30:00.000Z",
    });

    // (3) Marko becomes the holder of K1 and changes one condition.
    await db.exec(`INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by)
      VALUES ('${K1}', '${FAK_A}', '${MARKO_ID}', '${IVA_ID}')`);
    const changed = await put(MARKO, K1, { ...RULES, examCondition: "Položen kolokvij." });
    expect(changed.status).toBe(200);
    expect(changed.body.passingRules).toMatchObject({
      examCondition: "Položen kolokvij.",
      enteredByRole: "holder",
    });
    await db.exec(
      `UPDATE institution.course_holder SET valid_to = now() WHERE user_id = '${MARKO_ID}'`,
    );

    // (4) What only the database can tell: 422, and the rules stay as they were.
    for (const [what, rules] of [
      [
        "shares above 100",
        { ...RULES, elements: RULES.elements.map((e) => ({ ...e, sharePercent: 60 })) },
      ],
      [
        "a threshold above the points",
        { ...RULES, elements: [{ ...RULES.elements[0]!, threshold: 41 }] },
      ],
      ["a pass threshold above the sum of points", { ...RULES, passThreshold: 101 }],
      [
        "a falling scale",
        {
          ...RULES,
          gradeScale: [
            { grade: "2", minPoints: 60 },
            { grade: "3", minPoints: 55 },
          ],
        },
      ],
      [
        "grades mixed with pass",
        {
          ...RULES,
          gradeScale: [
            { grade: "2", minPoints: 50 },
            { grade: "pass", minPoints: 50 },
          ],
        },
      ],
      ["a threshold without its unit", { ...RULES, passThresholdUnit: null }],
      ["three decimals", { ...RULES, passThreshold: 50.125 }],
      [
        "a date that does not exist",
        { ...RULES, elements: [{ ...RULES.elements[0]!, date: "2026-02-30" }] },
      ],
      ["a condition of spaces only", { ...RULES, signatureCondition: "   " }],
      ["a bidirectional character", { ...RULES, signatureCondition: "Potpis‮." }],
    ] as const) {
      expect((await put(VESNA, K1, rules)).status, what).toBe(422);
    }
    expect((await get(VESNA, K1)).body.passingRules).toMatchObject({
      examCondition: "Položen kolokvij.",
      enteredByRole: "holder",
    });

    // (7) An escaped NUL and a lone surrogate: PostgreSQL refuses both in jsonb (22P05, 22P02).
    // The contract refuses them (422) and the port maps them to 422 should one get past it.
    const port = createCoursePassingRulesPort(withActor);
    for (const [what, text] of [
      ["an escaped NUL", "Potpis\u0000."],
      ["a lone surrogate", "Potpis\ud800."],
    ] as const) {
      const condition = { ...RULES, signatureCondition: text };
      const name = { ...RULES, elements: [{ ...RULES.elements[0]!, name: text }] };
      expect((await put(VESNA, K1, condition)).status, `${what} in a condition`).toBe(422);
      expect((await put(VESNA, K1, name)).status, `${what} in a name`).toBe(422);
      // The port as the route would call it had the text got past the schema.
      const unchecked: PassingRulesInput = JSON.parse(JSON.stringify(condition));
      expect(await port.write(VESNA.repeat(43), K1, unchecked), `${what} in the port`).toEqual({
        status: "invalid_input",
      });
    }
    expect((await get(VESNA, K1)).body.passingRules).toMatchObject({
      examCondition: "Položen kolokvij.",
      signatureCondition: "Prisutnost na 70 % nastave.",
    });

    // Marko, no longer the holder, teaches only a seminar group of K1: still 403 below.
    await db.exec(`INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
      VALUES ('${GROUP}', '${K1}', '${FAK_A}', 'Grupa pravila', '${VESNA_ID}')`);
    await db.exec(`INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by)
      VALUES ('${GROUP}', '${K1}', '${FAK_A}', '${MARKO_ID}', '${VESNA_ID}')`);

    // (5) Everyone else (Marko now a teacher of only a seminar group of K1): 403 within fak-a, 404 outside it; no session 401.
    for (const actor of [ANA, MARKO, IVA]) {
      expect((await get(actor, K1)).status, `${actor} reads`).toBe(403);
      expect((await put(actor, K1, EMPTY)).status, `${actor} writes`).toBe(403);
    }
    for (const [actor, course] of [
      [PETRA, K1],
      [VESNA, K3],
      [VESNA, "00000000-0000-4000-8000-00000000dead"],
    ] as const) {
      expect((await get(actor, course)).status, `${actor} reads ${course}`).toBe(404);
      expect((await put(actor, course, EMPTY)).status, `${actor} writes ${course}`).toBe(404);
    }
    expect((await get(PETRA, K3)).status).toBe(200);
    expect((await get(null, K1)).status).toBe(401);
    expect((await put(null, K1, EMPTY)).status).toBe(401);
    expect((await get(VESNA, K1)).body.passingRules).toMatchObject({ enteredByRole: "holder" });

    // (6) Empty rules remove the rules; the student reads null again.
    expect(await put(VESNA, K1, EMPTY)).toEqual({
      status: 200,
      body: { courseId: K1, passingRules: null },
    });
    expect(await studentPage()).toBeNull();
  } finally {
    await server?.close();
    await db.close();
  }
});
