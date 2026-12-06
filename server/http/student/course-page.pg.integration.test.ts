// KOL-SRV-MODEL acceptance over HTTP on the real function in PostgreSQL (migration 20261221720000):
// (1) a student of the course reads its page, with every unstated field null, no rules and their own
// assignments of the course; (2) once the metadata and the rules are entered they read as stored;
// (3) the teacher of the course, a student of another course, a person in no course and a student of
// another institution read the same 404; (4) no session is 401 and a cross-site read is 403. Every
// person, course and text is invented; the people and K1 to K3 are those of the shared pgTAP fixture.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createStudentCoursePageRouteFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "A"; // teacher of K1
const MARKO = "B"; // teacher of K2
const ANA = "D"; // student in K1
const BORIS = "F"; // in no course
const TOMO = "J"; // student in K3 of fak-b
const K1 = "00000000-0000-4000-8000-0000000000c1";
const K2 = "00000000-0000-4000-8000-0000000000c2";
const K3 = "00000000-0000-4000-8000-0000000000c3";
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const FAK_A = "00000000-0000-4000-8000-00000000000a";

it("a student reads the page of their course; everyone else reads 404", async () => {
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
      routes: [createStudentCoursePageRouteFor({ withActor })],
    });
    const base = `http://127.0.0.1:${server.port}/api/v1/student/courses/`;
    const read = async (actor: string | null, course: string, site = "same-origin") => {
      const headers: Record<string, string> = { "sec-fetch-site": site };
      if (actor !== null) headers.cookie = `__Host-ductus_session=${actor.repeat(43)}`;
      const got = await fetch(base + course, { headers });
      return { status: got.status, body: (await got.json()) as Record<string, unknown> };
    };

    // (1) Nothing from the source yet: the course itself, every other field null, no rules.
    const empty = await read(ANA, K1);
    expect(empty.status).toBe(200);
    expect(empty.body.course).toEqual({
      courseId: K1,
      name: "K1",
      academicYear: "2026/2027",
      ects: null,
      semester: null,
      status: null,
      holder: null,
      hours: [],
      links: { syllabus: null, merlin: null, studomat: null, examTerms: null },
      source: null,
      retrievedAt: null,
    });
    expect(empty.body.passingRules).toBeNull();
    expect(empty.body.assignments).toEqual([
      expect.objectContaining({ assignmentId: Z1, courseId: K1, courseName: "K1", title: "Z1" }),
    ]);

    // (2) The metadata and the rules, entered as the owner would.
    await db.exec(`
      INSERT INTO institution.course_profile (institution_id, course_id, ects, semester, course_status,
        holder_name, merlin_url, source, retrieved_at)
      VALUES ('${FAK_A}', '${K1}', 16.5, 'full_year', 'elective', 'Izmišljena Nositeljica',
        'https://merlin.primjer.invalid/k1', 'teacher', '2026-10-01 08:00:00+00');
      INSERT INTO institution.course_teaching_hours (institution_id, course_id, position, form, hours)
      VALUES ('${FAK_A}', '${K1}', 1, 'P', 30), ('${FAK_A}', '${K1}', 2, 'V', NULL);
      INSERT INTO institution.course_assessment (institution_id, course_id, exam_condition, entered_by_role)
      VALUES ('${FAK_A}', '${K1}', 'Potpis.', 'teacher');
      INSERT INTO institution.course_assessment_element (institution_id, course_id, position, name,
        share_percent, threshold, threshold_unit, due_on)
      VALUES ('${FAK_A}', '${K1}', 1, 'Kolokvij', 50, 40, 'percent', '2026-11-20');
      INSERT INTO institution.course_grade_band (institution_id, course_id, grade, min_points)
      VALUES ('${FAK_A}', '${K1}', 'pass', 60), ('${FAK_A}', '${K1}', 'fail', NULL);
    `);
    const filled = await read(ANA, K1);
    expect(filled.status).toBe(200);
    expect(filled.body.course).toMatchObject({
      ects: 16.5,
      semester: "full_year",
      status: "elective",
      holder: "Izmišljena Nositeljica",
      hours: [
        { form: "P", hours: 30 },
        { form: "V", hours: null },
      ],
      links: { syllabus: null, merlin: "https://merlin.primjer.invalid/k1" },
      source: "teacher",
      retrievedAt: "2026-10-01T08:00:00.000Z",
    });
    expect(filled.body.passingRules).toEqual({
      elements: [
        {
          name: "Kolokvij",
          points: null,
          sharePercent: 50,
          threshold: { value: 40, unit: "percent" },
          week: null,
          date: "2026-11-20",
        },
      ],
      passThreshold: null,
      signatureCondition: null,
      examCondition: "Potpis.",
      partialValidity: null,
      gradeScale: [
        { grade: "pass", minPoints: 60 },
        { grade: "fail", minPoints: null },
      ],
      enteredByRole: "teacher",
      enteredAt: null,
    });

    // (3) One 404 for everyone else, whatever the reason.
    for (const [actor, course] of [
      [VESNA, K1],
      [MARKO, K1],
      [BORIS, K1],
      [TOMO, K1],
      [ANA, K2],
      [ANA, K3],
      [ANA, "00000000-0000-4000-8000-00000000dead"],
    ] as const) {
      expect((await read(actor, course)).status, `${actor} ${course}`).toBe(404);
    }
    expect((await read(TOMO, K3)).status).toBe(200);

    // (4) No session, a cross-site read.
    expect((await read(null, K1)).status).toBe(401);
    expect((await read(ANA, K1, "cross-site")).status).toBe(403);
  } finally {
    await server?.close();
    await db.close();
  }
});
