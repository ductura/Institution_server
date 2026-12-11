import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";

import type { WithActor } from "../index.ts";
import { createCourseAggregateReader } from "./index.ts";

const fixtures = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", fixtures), "utf8");
const evidence = readFileSync(new URL("evidence-acceptance.inc", fixtures), "utf8").replace(
  /^\\ir institution\.inc\r?\n/mu,
  "",
);

it("uses the active course roster and work scopes in Postgres", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(institution);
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
    const read = createCourseAggregateReader(withActor);
    const result = await db.query<{ id: string }>("SELECT pg_temp.id('k1')::text AS id");
    const id = result.rows[0]!.id;
    const as = (actor: string) => read(actor.repeat(43), id);
    await expect(as("X")).resolves.toEqual({ status: "unauthenticated" });
    for (const actor of ["B", "C", "D", "I"]) {
      await expect(as(actor)).resolves.toEqual({ status: "not_found" });
    }
    await db.exec(`
      WITH extra AS (
        INSERT INTO identity.user_account
          (institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
        SELECT pg_temp.id('fak_a'), 'https://issuer.test', 'demo-aggregate-' || n,
               'demo-aggregate-' || n || '@fak-a.example'
          FROM generate_series(1, 3) n
        RETURNING id, institution_id
      )
      INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
      SELECT pg_temp.id('k1'), institution_id, id, 'student' FROM extra;

      UPDATE institution.course_member SET member_to = now()
       WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('dora');
    `);
    await expect(as("A")).resolves.toEqual({ status: "suppressed" });
    await db.exec(`
      INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
      VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('dora'), 'student')
    `);
    await expect(as("A")).resolves.toEqual({
      status: "available",
      notStarted: 5,
      inProgress: 0,
      submitted: 0,
      insights: { milestones: [], timeDistribution: { status: "suppressed" } },
    });
    // A work started only on a practice assignment does not change the snapshot.
    await db.exec(`
      SET CONSTRAINTS ALL DEFERRED;
      INSERT INTO institution.assignment
        (id, course_id, institution_id, current_version, created_by, is_practice)
      SELECT '00000000-0000-4000-8000-00000000a9a1', c.id, c.institution_id, 1, pg_temp.id('vesna'), true
        FROM institution.course c WHERE c.id = pg_temp.id('k1');
      INSERT INTO institution.assignment_version (
        assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
        ai_purposes, evidence_profile, import_allowed, created_by
      )
      SELECT '00000000-0000-4000-8000-00000000a9a1', 1, 'PROBNI', instructions, work_type, opens_at,
             due_at, ai_policy, ai_purposes, evidence_profile, import_allowed, created_by
        FROM institution.assignment_version
       WHERE assignment_id = pg_temp.id('z1') AND version_no = 1;
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
        ('project-practice', pg_temp.id('fak_a'), '00000000-0000-4000-8000-00000000a9a1', pg_temp.id('ana'));
      INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
      VALUES ('doc-practice', pg_temp.id('fak_a'), 'project-practice', pg_temp.id('ana'),
              encode(sha256(convert_to(repeat('p', 64), 'UTF8')), 'hex'));
      INSERT INTO evidence.document_revision
        (document_id, institution_id, revision, principal_id, content_hash)
      VALUES ('doc-practice', pg_temp.id('fak_a'), 0, pg_temp.id('ana'),
              encode(sha256(convert_to(repeat('p', 64), 'UTF8')), 'hex'));
      RESET ROLE;
    `);
    const practiceWorks = await db.query<{ works: string }>(`
      SELECT pg_temp.ask('vesna', $$ SELECT count(*) FROM app.assignment_works('00000000-0000-4000-8000-00000000a9a1') $$) AS works
    `);
    expect(practiceWorks.rows).toEqual([{ works: "1" }]);
    await expect(as("A")).resolves.toEqual({
      status: "available",
      notStarted: 5,
      inProgress: 0,
      submitted: 0,
      insights: { milestones: [], timeDistribution: { status: "suppressed" } },
    });
    await db.exec(`
      SELECT pg_temp.ask('vesna', $$ SELECT institution.set_course_holder({k1}, {vesna}) $$);
      INSERT INTO ref VALUES
        ('aggregate_group', pg_temp.ask('vesna', $$ SELECT institution.create_seminar_group({k1}, 'Izmišljena grupa') $$));
      SELECT pg_temp.ask('vesna', $$ SELECT institution.assign_group_teacher({aggregate_group}, {marko}) $$);
      SELECT pg_temp.ask('vesna', $$ SELECT institution.assign_group_student({aggregate_group}, {ana}) $$);
    `);
    const groupRoster = await db.query<{ students: string }>(`
      SELECT pg_temp.ask('marko', $$ SELECT count(*) FROM app.teacher_course_students({k1}) $$) AS students
    `);
    expect(groupRoster.rows).toEqual([{ students: "1" }]);
    await expect(as("B")).resolves.toEqual({ status: "not_found" });
    await db.exec(evidence);
    // Four not started, one started. Publishing either count would expose the other.
    await expect(as("A")).resolves.toEqual({ status: "suppressed" });
  } finally {
    await db.close();
  }
});

it("sums milestone timing and revisions in Postgres without any student", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(institution);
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
    const read = createCourseAggregateReader(withActor);
    const id = (await db.query<{ id: string }>("SELECT pg_temp.id('k1')::text AS id")).rows[0]!.id;
    // Ana, Dora and ten invented students; the last one leaves the course.
    // Every one has a work on Z1, and the first student has a second work.
    await db.exec(`
      WITH extra AS (
        INSERT INTO identity.user_account
          (institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
        SELECT pg_temp.id('fak_a'), 'https://issuer.test', 'demo-insight-' || n,
               'demo-insight-' || n || '@fak-a.example'
          FROM generate_series(1, 10) n
        RETURNING id, institution_id
      )
      INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
      SELECT pg_temp.id('k1'), institution_id, id, 'student' FROM extra;

      CREATE TEMP TABLE cohort AS
        SELECT row_number() OVER (ORDER BY m.user_id) AS n, m.user_id
          FROM institution.course_member m
         WHERE m.course_id = pg_temp.id('k1') AND m.role = 'student';
      GRANT SELECT ON cohort TO PUBLIC;
      UPDATE institution.course_member SET member_to = now()
       WHERE course_id = pg_temp.id('k1') AND user_id = (SELECT user_id FROM cohort WHERE n = 12);

      SET CONSTRAINTS ALL DEFERRED;
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
      SELECT 'ins-p-' || n, pg_temp.id('fak_a'), pg_temp.id('z1'), user_id FROM cohort;
      INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
      SELECT 'ins-d-' || n, pg_temp.id('fak_a'), 'ins-p-' || n, user_id,
             encode(sha256(convert_to(repeat('i', 64), 'UTF8')), 'hex') FROM cohort;
      INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
      SELECT 'ins-d-1b', pg_temp.id('fak_a'), 'ins-p-1', user_id,
             encode(sha256(convert_to(repeat('i', 64), 'UTF8')), 'hex') FROM cohort WHERE n = 1;
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
      SELECT d.id, d.institution_id, 0, d.principal_id, d.current_content_hash
        FROM evidence.document d WHERE d.id LIKE 'ins-d-%';
      RESET ROLE;

      SET LOCAL ROLE ductus_identity;
      INSERT INTO institution.work_milestone (id, institution_id, assignment_id, position, title, due_at) VALUES
        ('00000000-0000-4000-8000-0000000005a1', pg_temp.id('fak_a'), pg_temp.id('z1'), 1, 'Nacrt', '2026-01-10T12:00:00Z'),
        ('00000000-0000-4000-8000-0000000005a2', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'Poglavlje', '2026-01-20T12:00:00Z');
      -- Nacrt: students 1-6 sent it 72 hours early, 7-12 an hour late; 7-11 were sent back for a
      -- revision. Student 12 has left the course. Poglavlje: 1-5 sent it an hour early, nobody else.
      INSERT INTO institution.work_milestone_progress
        (institution_id, document_id, milestone_id, state, submitted_revision, submitted_at,
         revision_comment, revision_requested_at)
      SELECT pg_temp.id('fak_a'), 'ins-d-' || n, '00000000-0000-4000-8000-0000000005a1',
             CASE WHEN n BETWEEN 7 AND 11 THEN 'revision_requested' ELSE 'submitted' END, 0,
             CASE WHEN n <= 6 THEN timestamptz '2026-01-07T12:00:00Z' ELSE timestamptz '2026-01-10T13:00:00Z' END,
             CASE WHEN n BETWEEN 7 AND 11 THEN 'Izmišljena napomena' END,
             CASE WHEN n BETWEEN 7 AND 11 THEN timestamptz '2026-01-11T12:00:00Z' END
        FROM cohort;
      INSERT INTO institution.work_milestone_progress
        (institution_id, document_id, milestone_id, state, submitted_revision, submitted_at)
      SELECT pg_temp.id('fak_a'), 'ins-d-' || n, '00000000-0000-4000-8000-0000000005a2', 'submitted', 0,
             timestamptz '2026-01-20T11:00:00Z'
        FROM cohort WHERE n <= 5;
      -- A work-specific deadline replaces the milestone's: student 7's late submission is then in time.
      INSERT INTO institution.work_milestone_deadline (institution_id, document_id, milestone_id, due_at)
      VALUES (pg_temp.id('fak_a'), 'ins-d-7', '00000000-0000-4000-8000-0000000005a1', '2026-01-12T12:00:00Z');
      RESET ROLE;
    `);
    const as = (actor: string) => read(actor.repeat(43), id);
    const first = await as("A");
    if (first.status !== "available") throw new Error(`expected available, got ${first.status}`);
    // Student 7 is in time through the own deadline (1 hour after 10 Jan, 12 Jan due): 7 on time, 4 late.
    expect(first.insights.milestones).toEqual([
      expect.objectContaining({
        position: 1,
        title: "Nacrt",
        timing: { status: "suppressed" }, // 4 late: a nonempty cell below five
        revision: { status: "available", students: 5, ofStudents: 11 },
      }),
      expect.objectContaining({
        position: 2,
        title: "Poglavlje",
        timing: { status: "available", onTime: 5, late: 0, notSubmitted: 6 },
        revision: { status: "available", students: 0, ofStudents: 11 },
      }),
    ]);
    // Only the published milestone feeds the distribution: five in the last two days is a safe cell.
    expect(first.insights.timeDistribution).toEqual({
      status: "available",
      earlier: 0,
      lastTwoDays: 5,
      afterDue: 0,
    });
    await db.exec(`
      SET LOCAL ROLE ductus_identity;
      DELETE FROM institution.work_milestone_deadline WHERE document_id = 'ins-d-7';
      RESET ROLE;
    `);
    const second = await as("A");
    if (second.status !== "available") throw new Error("expected available");
    expect(second.insights.milestones[0]!.timing).toEqual({
      status: "available",
      onTime: 6,
      late: 5,
      notSubmitted: 0,
    });
    expect(second.insights.timeDistribution).toEqual({
      status: "available",
      earlier: 6,
      lastTwoDays: 5,
      afterDue: 5,
    });
    // Works started before the teacher joined leave the teacher's scope: the snapshot is
    // suppressed by the existing coverage rule and the call does not fail. (The exception
    // guard around the milestone reader is a second line behind that rule.)
    await db.exec(`
      UPDATE institution.course_member SET member_from = now() + interval '1 hour'
       WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND role = 'teacher';
    `);
    const late = await as("A");
    expect(late).toEqual({ status: "suppressed" });
    await db.exec(`
      UPDATE institution.course_member SET member_from = now() - interval '1 hour'
       WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('vesna') AND role = 'teacher';
    `);
    // Another course's teacher reads nothing, and no student field is in the result.
    await expect(as("B")).resolves.toEqual({ status: "not_found" });
    expect(JSON.stringify(second)).not.toMatch(
      /student[_-]?id|given_name|izmi[sš]ljen[ao] napomena/iu,
    );
  } finally {
    await db.close();
  }
});
