// NF-A-NOVA-GODINA-SRV acceptance over HTTP on the real functions in PostgreSQL (migration
// 20261222100000 and the existing admin_create_course and create_seminar_group): (1) a student
// and a teacher are 403; (2) the administrator previews 2027/2028 from 2026/2027: K1 (holder,
// groups) is to be created, K2 without a holder is not, and nothing is written; (3) another
// institution's administrator does not find K1 (404) and K2 is 409; (4) confirming creates K1
// with its holder and its groups, empty, and no student; confirming again answers the same and
// creates nothing, and the new K1 is run by the faculty of the old one (FAK-15-SRV), which the
// trail names as its source; the preview then shows K1 as exists; (5) a year of two years is 422. Every person, course and text is invented; the people and K1 to
// K3 are those of the shared pgTAP fixture.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createYearOpeningRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "A"; // teacher of K1
const IVA = "C"; // administrator of fak-a
const ANA = "D"; // student in K1
const LEA = "H"; // administrator of fak-b
const VESNA_ID = "00000000-0000-4000-8000-000000000101";
const IVA_ID = "00000000-0000-4000-8000-000000000103";
const FAK_A = "00000000-0000-4000-8000-00000000000a";
const K1 = "00000000-0000-4000-8000-0000000000c1";
const K2 = "00000000-0000-4000-8000-0000000000c2";

it("the administrator previews and confirms the opening of an academic year", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    // K1 has a holder and two groups (Ana in one); K2 has no holder.
    await db.query(
      `INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by)
       VALUES ($1, $2, $3, $4)`,
      [K1, FAK_A, VESNA_ID, IVA_ID],
    );
    await db.query(
      `INSERT INTO institution.seminar_group (course_id, institution_id, name, created_by)
       VALUES ($1, $2, 'Grupa 1', $3), ($1, $2, 'Grupa 2', $3)`,
      [K1, FAK_A, VESNA_ID],
    );
    // A university of two units on one home organisation; Alfa runs K1.
    await db.exec(`
      INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org) VALUES
        ('alfa-test', 'Fakultet Alfa (test)', 'zajednicka.example', true),
        ('beta-test', 'Fakultet Beta (test)', 'zajednicka.example', true);
      UPDATE identity.institution SET aai_home_org = 'zajednicka.example' WHERE id = '${FAK_A}';
      UPDATE institution.course SET unit_id = 'alfa-test' WHERE id = '${K1}';`);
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
      routes: createYearOpeningRoutesFor({ withActor }),
    });
    const base = `http://127.0.0.1:${server.port}/api/v1/institution/admin/year-openings`;
    const post = async (actor: string, url: string, body: Record<string, unknown>) => {
      const got = await fetch(url, {
        method: "POST",
        headers: {
          cookie: `__Host-ductus_session=${actor.repeat(43)}`,
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
      return { status: got.status, body: (await got.json()) as Record<string, unknown> };
    };
    const preview = (actor: string, academicYear: string) =>
      post(actor, `${base}/preview`, { academicYear });
    const open = (actor: string, sourceCourseIds: string[]) =>
      post(actor, base, { academicYear: "2027/2028", sourceCourseIds });
    const count = async (sql: string) =>
      (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`)).rows[0]!.n;
    const newCourses = () => count("institution.course WHERE academic_year = '2027/2028'");

    // (1)
    expect((await preview(ANA, "2027/2028")).status).toBe(403);
    expect((await preview(VESNA, "2027/2028")).status).toBe(403);
    expect((await open(VESNA, [K1])).status).toBe(403);

    // (2)
    const first = await preview(IVA, "2027/2028");
    expect(first.status).toBe(200);
    expect(first.body).toEqual({
      academicYear: "2027/2028",
      sourceYear: "2026/2027",
      courses: [
        {
          sourceCourseId: K1,
          name: "K1",
          aiPolicy: "partially_allowed",
          holderId: VESNA_ID,
          groups: ["Grupa 1", "Grupa 2"],
          action: "create",
          courseId: null,
        },
        {
          sourceCourseId: K2,
          name: "K2",
          aiPolicy: "prohibited",
          holderId: null,
          groups: [],
          action: "no_holder",
          courseId: null,
        },
      ],
      settings: { facultyRules: [], milestoneTemplate: null, workTemplates: [] },
    });
    expect(await newCourses()).toBe(0);

    // (3)
    expect((await open(LEA, [K1])).status).toBe(404);
    expect((await open(IVA, [K1, K2])).status).toBe(409);
    expect(await newCourses()).toBe(0);

    // (4)
    const opened = await open(IVA, [K1.toUpperCase()]);
    expect(opened.status).toBe(200);
    const created = (opened.body["courses"] as { sourceCourseId: string; courseId: string }[])[0]!;
    expect(created.sourceCourseId).toBe(K1);
    expect(await newCourses()).toBe(1);
    const members = await db.query(
      'SELECT user_id AS "userId", role FROM institution.course_member WHERE course_id = $1',
      [created.courseId],
    );
    expect(members.rows).toEqual([{ userId: VESNA_ID, role: "teacher" }]);
    const course = await db.query(
      'SELECT name, ai_policy AS "aiPolicy", unit_id AS "unitId" FROM institution.course WHERE id = $1',
      [created.courseId],
    );
    expect(course.rows).toEqual([
      { name: "K1", aiPolicy: "partially_allowed", unitId: "alfa-test" },
    ]);
    const trail = await db.query(
      'SELECT course_id AS "courseId", source_course_id AS "source" FROM audit.course_unit_event',
    );
    expect(trail.rows).toEqual([{ courseId: created.courseId, source: K1 }]);
    expect(await count(`institution.seminar_group WHERE course_id = '${created.courseId}'`)).toBe(
      2,
    );
    expect(
      await count(`institution.seminar_group_member WHERE course_id = '${created.courseId}'`),
    ).toBe(0);
    expect(await open(IVA, [K1])).toEqual(opened);
    expect(await newCourses()).toBe(1);
    const after = await preview(IVA, "2027/2028");
    expect((after.body["courses"] as { action: string; courseId: string }[])[0]).toMatchObject({
      action: "exists",
      courseId: created.courseId,
    });

    // (5)
    expect((await preview(IVA, "2027/2029")).status).toBe(422);
  } finally {
    await server?.close();
    await db.close();
  }
});
