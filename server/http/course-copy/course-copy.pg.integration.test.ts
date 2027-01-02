// FUN-KOPIJA-SRV acceptance over HTTP on the real RPC in PostgreSQL (institution.copy_course_assignments,
// FUN-KOPIJA-BAZA): (1) a teacher of both courses gets 201 and copies that carry the milestones,
// moved by the shift; (2) a teacher of only one course, a student and another institution's
// teacher get the same 404; (3) the same key answers the same ids; (4) a refused copy is 422 and
// writes nothing. Every person, course and text is invented; the people and K1 to K3 are those of
// the shared pgTAP fixture.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import { createTeacherCoursesReader, type WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createCourseCopyRouteFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "A"; // teacher of K1, and here of K4 and K5
const MARKO = "B"; // teacher of K2, and here of K4
const ANA = "D"; // student in K1
const PETRA = "I"; // teacher of K3, another institution
const FAK_A = "00000000-0000-4000-8000-00000000000a";
const VESNA_ID = "00000000-0000-4000-8000-000000000101";
const MARKO_ID = "00000000-0000-4000-8000-000000000102";
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const Z7 = "00000000-0000-4000-8000-0000000000a7";
const K1 = "00000000-0000-4000-8000-0000000000c1";
const K2 = "00000000-0000-4000-8000-0000000000c2";
const K3 = "00000000-0000-4000-8000-0000000000c3";
const K4 = "00000000-0000-4000-8000-0000000000c4";
const K5 = "00000000-0000-4000-8000-0000000000c5";

// K4 (next year) is taught by Vesna and Marko, K5 (AI prohibited) by Vesna alone. K1 also has Z7,
// due before Z1, and Z1 has two milestones with dates and one without.
const SETUP = `
INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
VALUES ('${K4}', '${FAK_A}', 'K4', '2027/2028', 'partially_allowed', '${VESNA_ID}'),
       ('${K5}', '${FAK_A}', 'K5', '2027/2028', 'prohibited', '${VESNA_ID}');
INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
VALUES ('${K4}', '${FAK_A}', '${VESNA_ID}', 'teacher'), ('${K4}', '${FAK_A}', '${MARKO_ID}', 'teacher'),
       ('${K5}', '${FAK_A}', '${VESNA_ID}', 'teacher');
INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
VALUES ('${Z7}', '${K1}', '${FAK_A}', 1, '${VESNA_ID}');
INSERT INTO institution.assignment_version (
  assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
  evidence_profile, import_allowed, created_by)
VALUES ('${Z7}', 1, 'Izmišljeni kratki esej', 'Upute za izmišljeni zadatak.', 'essay', now(),
        now() + interval '10 days', 'prohibited', '{}', 'basic', false, '${VESNA_ID}');
INSERT INTO institution.work_milestone (institution_id, assignment_id, position, title, description, due_at, submits)
VALUES ('${FAK_A}', '${Z1}', 1, 'Izmišljeni nacrt', 'Izmišljeni opis nacrta.', now() + interval '5 days', 'current_version'),
       ('${FAK_A}', '${Z1}', 2, 'Izmišljena prva verzija', '', now() + interval '15 days', 'current_version'),
       ('${FAK_A}', '${Z1}', 3, 'Izmišljena tema', 'Bez roka.', NULL, 'topic_text');
`;

// The milestones of an assignment with their dates moved by $2 calendar days in Europe/Zagreb.
const MILESTONES = `SELECT position, title, description, submits,
    ((due_at AT TIME ZONE 'Europe/Zagreb') + $2::int * interval '1 day') AT TIME ZONE 'Europe/Zagreb' AS "dueAt"
  FROM institution.work_milestone WHERE assignment_id = $1 ORDER BY position`;
const DATES = `SELECT ((v.opens_at AT TIME ZONE 'Europe/Zagreb') + $2::int * interval '1 day') AT TIME ZONE 'Europe/Zagreb' AS "opensAt",
    ((v.due_at AT TIME ZONE 'Europe/Zagreb') + $2::int * interval '1 day') AT TIME ZONE 'Europe/Zagreb' AS "dueAt",
    a.course_id AS "courseId", a.current_version AS "version"
  FROM institution.assignment a JOIN institution.assignment_version v
    ON v.assignment_id = a.id AND v.version_no = a.current_version
 WHERE a.id = $1`;
const COUNTS = `SELECT (SELECT count(*)::int FROM institution.assignment) AS assignments,
    (SELECT count(*)::int FROM institution.work_milestone) AS milestones,
    (SELECT count(*)::int FROM institution.course_copy_request) AS requests`;

it("copies a course's assignments with their milestones for a teacher of both, and nobody else", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(SETUP);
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
      routes: [createCourseCopyRouteFor({ withActor })],
    });
    const post = (actor: string, from: string, body: Record<string, unknown>) =>
      fetch(`http://127.0.0.1:${server!.port}/api/v1/teacher/courses/${from}/assignments-copy`, {
        method: "POST",
        headers: {
          cookie: `__Host-ductus_session=${actor.repeat(43)}`,
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
    // OC-53: the list names the AI level of an assignment under its course's rule, none under a stricter one.
    const listed = await createTeacherCoursesReader(withActor)(VESNA.repeat(43));
    const first = listed.ok ? listed.courses.find((course) => course.id === K1)! : undefined;
    expect(
      Object.fromEntries(first!.assignments.map((a) => [a.id, [a.aiPolicy, a.aiLevelKey]])),
    ).toMatchObject({ [Z1]: [first!.aiPolicy, first!.aiLevelKey], [Z7]: ["prohibited", null] });
    type Counts = { assignments: number; milestones: number; requests: number };
    const counts = async () => (await db.query<Counts>(COUNTS)).rows[0]!;
    const before = await counts();

    // (2) a teacher of only one of the courses, a student and another institution: the same 404,
    // and nothing written.
    for (const [actor, from, to] of [
      [MARKO, K1, K4],
      [VESNA, K1, K2],
      [ANA, K1, K4],
      [PETRA, K1, K4],
      [PETRA, K3, K4],
      [VESNA, K3, K4],
    ] as const) {
      const got = await post(actor, from, {
        requestKey: randomUUID(),
        targetCourseId: to,
        shiftDays: 364,
      });
      expect(got.status, `${actor} ${from} ${to}`).toBe(404);
      expect(await got.json()).toMatchObject({ code: "not_found" });
    }
    expect(await counts()).toEqual(before);

    // (4) Z1 allows more AI than K5: 422 and none of the copies, not even Z7's, is written.
    const refused = await post(VESNA, K1, {
      requestKey: randomUUID(),
      targetCourseId: K5,
      shiftDays: 364,
    });
    expect(refused.status).toBe(422);
    // The same course twice is 422 as well.
    const same = await post(VESNA, K1, {
      requestKey: randomUUID(),
      targetCourseId: K1,
      shiftDays: 0,
    });
    expect(same.status).toBe(422);
    expect(await counts()).toEqual(before);

    // (1) Vesna teaches K1 and K4: both assignments, Z7 first (earlier deadline).
    const requestKey = randomUUID();
    const made = await post(VESNA, K1, { requestKey, targetCourseId: K4, shiftDays: 364 });
    expect(made.status).toBe(201);
    expect(made.headers.get("cache-control")).toBe("no-store");
    const { copies } = (await made.json()) as { copies: { sourceId: string; id: string }[] };
    expect(copies.map((c) => c.sourceId)).toEqual([Z7, Z1]);
    for (const { sourceId, id } of copies) {
      expect(id).not.toBe(sourceId);
      const [source] = (await db.query(DATES, [sourceId, 364])).rows;
      const [copy] = (await db.query(DATES, [id, 0])).rows;
      expect(copy).toEqual({ ...source, courseId: K4, version: 1 });
      // The milestones come with the copy, moved by the same days; none for Z7.
      expect((await db.query(MILESTONES, [id, 0])).rows).toEqual(
        (await db.query(MILESTONES, [sourceId, 364])).rows,
      );
    }
    expect((await db.query(MILESTONES, [copies[1]!.id, 0])).rows).toHaveLength(3);
    const after = await counts();
    expect(after).toEqual({
      assignments: before.assignments + 2,
      milestones: before.milestones + 3,
      requests: before.requests + 1,
    });

    // (3) the same key answers the same ids and writes nothing more; other arguments are 409.
    const again = await post(VESNA, K1, { requestKey, targetCourseId: K4, shiftDays: 364 });
    expect(again.status).toBe(201);
    expect(await again.json()).toEqual({ copies });
    const other = await post(VESNA, K1, { requestKey, targetCourseId: K4, shiftDays: 365 });
    expect(other.status).toBe(409);
    expect(await counts()).toEqual(after);
  } finally {
    await server?.close();
    await db.close();
  }
});
