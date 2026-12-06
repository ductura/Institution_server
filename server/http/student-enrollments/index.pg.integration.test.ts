import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";
import { createStudentEnrollmentsRouteFor } from "./index.ts";

// SRV-STUDENT-KOLEGIJI (Ductus#2063), the finding of 3 Dec: a student enrols
// with a code in a course without an assignment and finds it again here.
// Through HTTP and ductus_app on the real function; every person, course,
// group and code is invented (db/main/tests/fixtures/institution.inc).
const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", FIXTURES), "utf8");
const K1 = "00000000-0000-4000-8000-0000000000c1";
const K2 = "00000000-0000-4000-8000-0000000000c2";
const K3 = "00000000-0000-4000-8000-0000000000c3";
const K4 = "00000000-0000-4000-8000-0000000000c4";
const GROUP = "00000000-0000-4000-8000-0000000000e1";
const FAK_A = "00000000-0000-4000-8000-00000000000a";
const FAK_B = "00000000-0000-4000-8000-00000000000b";
const VESNA = "00000000-0000-4000-8000-000000000101";
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

it("lists only the caller's own enrolments, also a course without an assignment", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(institution);
    await db.query(
      `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
       VALUES ($1, $2, 'Čitanje izvora', '2025/2026', 'prohibited', $3)`,
      [K4, FAK_A, VESNA],
    );
    await db.query(
      `INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
       VALUES ($1, $2, $3, 'teacher')`,
      [K4, FAK_A, VESNA],
    );
    await db.query(
      `INSERT INTO institution.course_enrollment_code (course_id, code_hash, valid_until, active, created_by)
       VALUES ($1, pg_temp.code_hash('KOD-K4-PRAZNI'), now() + interval '30 days', true, $2)`,
      [K4, VESNA],
    );
    await db.query(
      `INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
       VALUES ($1, $2, $3, 'Grupa A', $4)`,
      [GROUP, K1, FAK_A, VESNA],
    );
    await db.query(
      `INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by)
       VALUES ($1, $2, $3, pg_temp.id('ana'), $4)`,
      [GROUP, K1, FAK_A, VESNA],
    );
    const { rows: actors } = await db.query<{ name: string; token: string }>(
      "SELECT name, token FROM tok",
    );
    const tokens = new Map(actors.map(({ name, token }) => [name, token]));
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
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
      });
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
      databases: createDatabases(),
      routes: [createStudentEnrollmentsRouteFor({ withActor })],
    });
    const read = (actor: string) =>
      fetch(`http://127.0.0.1:${server!.port}/api/v1/student/enrollments`, {
        headers: tokens.get(actor)
          ? {
              cookie: `__Host-ductus_session=${tokens.get(actor)}`,
              "sec-fetch-site": "same-origin",
            }
          : {},
      });
    const list = async (actor: string) => {
      const response = await read(actor);
      expect(response.status, actor).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const { enrollments } = (await response.json()) as {
        enrollments: { courseId: string; enrolledAt: string }[];
      };
      for (const { enrolledAt } of enrollments) expect(enrolledAt).toMatch(INSTANT);
      return enrollments;
    };

    // Own: K1 with her group; no course profile yet, so semester and ECTS are null.
    expect(await list("ana")).toEqual([
      {
        courseId: K1,
        courseName: "K1",
        academicYear: "2026/2027",
        group: { id: GROUP, name: "Grupa A" },
        enrolledAt: expect.any(String),
        semester: null,
        ects: null,
      },
    ]);

    // KOL-SRV-UPISI-SEMESTAR: profiles of K1, of K2 (Ana is no student of it) and of K3 (fak-b).
    await db.query(
      `INSERT INTO institution.course_profile (institution_id, course_id, ects, semester)
       VALUES ($1, $2, 16.5, 'full_year'), ($1, $3, 5, 'winter'), ($4, $5, 6, 'summer')`,
      [FAK_A, K1, K2, FAK_B, K3],
    );
    expect(await list("ana")).toEqual([
      expect.objectContaining({ courseId: K1, semester: "full_year", ects: 16.5 }),
    ]);

    // The finding: enrolled with a code in K4, which has no assignment yet.
    const { rows } = await db.query<{ answer: string }>("SELECT pg_temp.ask($1, $2) AS answer", [
      "ana",
      "SELECT outcome FROM institution.enroll_with_code('KOD-K4-PRAZNI')",
    ]);
    expect(rows[0]?.answer).toBe("enrolled_no_assignment");
    const after = await list("ana");
    expect(after.map(({ courseId }) => courseId)).toEqual([K4, K1]);
    expect(after[0]).toEqual({
      courseId: K4,
      courseName: "Čitanje izvora",
      academicYear: "2025/2026",
      group: null,
      enrolledAt: expect.any(String),
      semester: null,
      ects: null,
    });

    // Another student of K1 reads her own row only, without Ana's group or K4.
    expect((await list("dora")).map(({ courseId }) => courseId)).toEqual([K1]);
    expect(JSON.stringify(await list("dora"))).not.toContain(GROUP);
    // Another institution: K3 only, with its own profile, nothing of fak-a.
    expect(await list("tomo")).toEqual([
      expect.objectContaining({ courseId: K3, semester: "summer", ects: 6 }),
    ]);
    // No course, and a teacher who is no student: an empty list, 200; K2's profile adds nothing.
    expect(await list("boris")).toEqual([]);
    expect(await list("vesna")).toEqual([]);
    expect(await list("marko")).toEqual([]);
    // No session, an expired and an unknown one: 401.
    for (const actor of ["anon", "expired", "unknown"]) {
      expect((await read(actor)).status, actor).toBe(401);
    }
  } finally {
    await server?.close();
    await db.close();
  }
});
