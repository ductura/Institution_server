// SRV-OCJENE-KOLEGIJ-POPIS: teacher.course-work-grades.get over HTTP against the migrated
// PostgreSQL. The course teacher reads the latest working grade of every graded work of the
// course, by the students' names; a seminar group teacher only the own group, without the title;
// anyone else, another institution, an unknown and a malformed course are the same 404. An
// assignment graded anonymously is named and left out until the reveal. The read writes nothing.
// Every person, text and id is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive, settled } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createWorkRubricRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const uuid = (tail: string) => `00000000-0000-4000-8000-${tail.padStart(12, "0")}`;
// Tokens of db/main/tests/fixtures/institution.inc: one letter per person, by id.
const VESNA = "A".repeat(43); // teacher of K1
const MARKO = "B".repeat(43); // teacher of K2, later of a seminar group of K1
const IVA = "C".repeat(43); // administrator
const ANA_TOKEN = "D".repeat(43); // student of K1
const BORIS = "F".repeat(43); // a teacher who joins K1 after its works were started
const PETRA = "I".repeat(43); // teacher of another institution
const [K1, K2] = [uuid("c1"), uuid("c2")];
const [Z1, Z4, Z5] = [uuid("a1"), uuid("a4"), uuid("a5")];
const [ANA, DORA] = [uuid("104"), uuid("105")];

type Row = Record<string, unknown>;
type Body = { readonly grades: readonly Row[]; readonly anonymousAssignmentIds: readonly string[] };

it("lists the latest working grades of a course to its teacher only", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let running: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    for (const name of ["institution.inc", "evidence-acceptance.inc"]) {
      await db.exec(
        readFileSync(new URL(name, FIXTURES), "utf8").replace(
          /^(?:CREATE EXTENSION IF NOT EXISTS pgtap;|\\ir institution\.inc)\r?\n/mu,
          "",
        ),
      );
    }
    // Z4 and Z5 next to Z1 in K1; Ana works on Z1 and Z4, Dora on all three. Z5 is graded
    // anonymously. Dora's work on Z4 has no grade.
    await db.exec(`
      SET CONSTRAINTS ALL DEFERRED;
      INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
      VALUES (pg_temp.id('ana'), pg_temp.id('fak_a'), 'Ana', 'Šimić'),
             (pg_temp.id('dora'), pg_temp.id('fak_a'), 'Dora', 'Zorić')
      ON CONFLICT (user_id) DO UPDATE SET given_name = excluded.given_name, family_name = excluded.family_name;
      INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
      SELECT id, '${K1}', pg_temp.id('fak_a'), 1, pg_temp.id('vesna')
        FROM unnest('{${Z4},${Z5}}'::uuid[]) id;
      INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type,
        opens_at, due_at, ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
      SELECT id, 1, 'Izmišljeni zadatak', 'Izmišljene upute.', 'essay', now(), now() + interval '30 days',
             'prohibited', '{}', 'basic', false, pg_temp.id('vesna')
        FROM unnest('{${Z4},${Z5}}'::uuid[]) id;
      CREATE TEMP TABLE work AS SELECT * FROM (VALUES
        ('doc-a4', '${Z4}'::uuid, 'ana'), ('doc-d1', '${Z1}', 'dora'),
        ('doc-d4', '${Z4}', 'dora'), ('doc-d5', '${Z5}', 'dora')) AS w (id, assignment_id, owner);
      INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
      SELECT 'p-' || id, pg_temp.id('fak_a'), assignment_id, pg_temp.id(owner) FROM work;
      INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
      SELECT id, pg_temp.id('fak_a'), 'p-' || id, pg_temp.id(owner), pg_temp.h('a') FROM work;
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
      SELECT id, pg_temp.id('fak_a'), 0, pg_temp.id(owner), pg_temp.h('a') FROM work;
      SET CONSTRAINTS ALL IMMEDIATE;
    `);
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
        await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
        await db.exec("SET LOCAL ROLE ductus_app");
        try {
          return await run({
            async query<T>(text: string, values?: readonly unknown[]) {
              const { rows } = await db.query<T>(text, [...(values ?? [])]);
              return { rows, rowCount: rows.length };
            },
          });
        } finally {
          await db.exec("RESET ROLE");
          await db.query("SELECT set_config('app.session_token', '', true)");
        }
      });
    running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
      routes: createWorkRubricRoutesFor({ withActor }),
    });
    const base = `http://127.0.0.1:${running.port}/api/v1/teacher/courses`;
    const get = (token: string | null, course = K1) =>
      fetch(`${base}/${course}/work-grades`, {
        headers: token === null ? {} : { cookie: `__Host-ductus_session=${token}` },
      });
    const read = async (token: string, course = K1) => {
      const response = await get(token, course);
      expect(response.status).toBe(200);
      return (await response.json()) as Body;
    };
    const rowsOf = ({ grades }: Body) => grades.map((g) => `${g.documentId}:${g.grade}`);

    // A course without a grade is an empty list, not a refusal.
    expect(await read(VESNA)).toEqual({ official: false, grades: [], anonymousAssignmentIds: [] });

    await db.exec(`
      INSERT INTO collaboration.anonymous_grading_event (institution_id, assignment_id, kind, actor_id)
      VALUES (pg_temp.id('fak_a'), '${Z5}', 'enabled', pg_temp.id('vesna'));
      INSERT INTO collaboration.assessment_publication (id, institution_id, document_id, assignment_id,
        owner_id, author_id, rubric_version, selected_levels, feedback)
      VALUES ('${uuid("e0a")}', pg_temp.id('fak_a'), 'doc-d1', '${Z1}', '${DORA}', pg_temp.id('vesna'), 0,
              '[]', 'Izmišljeno obrazloženje.');
    `);
    // Ana's grade of Z1 was changed: the list has the second entry only.
    await db.exec(`
      INSERT INTO collaboration.work_grade (id, institution_id, author_id, document_id, assignment_id,
        owner_id, grade, reason, published, replaces_id, points, max_points, assessment_publication_id)
      SELECT coalesce(g.id, gen_random_uuid()), pg_temp.id('fak_a'), pg_temp.id('vesna'), g.document_id,
             g.assignment_id, g.owner_id, g.grade, g.reason, g.publication IS NOT NULL, g.replaces_id,
             g.points, g.max_points, g.publication
        FROM (VALUES
          ('${uuid("e01")}'::uuid, 'doc-a', '${Z1}'::uuid, '${ANA}'::uuid, '5', NULL, NULL::uuid, NULL::numeric,
           NULL::numeric, NULL::uuid),
          (NULL, 'doc-a', '${Z1}', '${ANA}', '2', 'Izmišljeni razlog.', '${uuid("e01")}', 7.5, 20, NULL),
          (NULL, 'doc-a4', '${Z4}', '${ANA}', 'pass', NULL, NULL, NULL, NULL, NULL),
          (NULL, 'doc-d1', '${Z1}', '${DORA}', '4', NULL, NULL, NULL, NULL, '${uuid("e0a")}'),
          (NULL, 'doc-d5', '${Z5}', '${DORA}', '3', NULL, NULL, NULL, NULL, NULL)
        ) AS g (id, document_id, assignment_id, owner_id, grade, reason, replaces_id, points, max_points,
                publication);
    `);
    const state = async () =>
      (
        await db.query<Row>(`SELECT (SELECT count(*)::int FROM collaboration.work_grade) AS grades,
                                    (SELECT count(*)::int FROM audit.access_log) AS log`)
      ).rows[0];
    const before = await state();

    // The course teacher: the latest entry of each graded work, by name (Š before Z), never by
    // grade; the anonymous Z5 is named and none of its grades is there.
    const response = await get(VESNA);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const ana = {
      studentId: ANA,
      givenName: "Ana",
      familyName: "Šimić",
      groupName: null,
      published: false,
      recordedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/u),
    };
    expect(await response.json()).toEqual({
      official: false,
      grades: [
        {
          ...ana,
          assignmentId: Z1,
          assignmentTitle: "Z1",
          documentId: "doc-a",
          grade: "2",
          points: { value: 7.5, max: 20 },
        },
        {
          ...ana,
          assignmentId: Z4,
          assignmentTitle: "Izmišljeni zadatak",
          documentId: "doc-a4",
          grade: "pass",
          points: null,
        },
        {
          ...ana,
          assignmentId: Z1,
          assignmentTitle: "Z1",
          documentId: "doc-d1",
          studentId: DORA,
          givenName: "Dora",
          familyName: "Zorić",
          grade: "4",
          points: null,
          published: true,
        },
      ],
      anonymousAssignmentIds: [Z5],
    });
    expect(await read(VESNA, K1.toUpperCase())).toMatchObject({ anonymousAssignmentIds: [Z5] });

    // One 404 for everyone without the relation, the same as for an unknown or malformed course.
    const refusals = [
      await get(MARKO),
      await get(IVA),
      await get(ANA_TOKEN),
      await get(PETRA),
      await get(VESNA, K2),
      await get(VESNA, uuid("dead")),
      await get(VESNA, "k1"),
    ];
    const problems = await Promise.all(
      refusals.map(async (r) => {
        const problem = (await r.json()) as Row;
        return { status: r.status, problem: { ...problem, requestId: null } };
      }),
    );
    for (const problem of problems) expect(problem).toEqual(problems[5]);
    expect(problems[5]).toMatchObject({ status: 404, problem: { code: "not_found" } });
    expect((await get(null)).status).toBe(401);
    expect((await get("X".repeat(43))).status).toBe(401);
    // Marko reads the own course, and nothing of K1 is in it.
    expect(await read(MARKO, K2)).toMatchObject({ grades: [], anonymousAssignmentIds: [] });

    // A teacher of Dora's seminar group reads Dora only, without the title of the assignment; a
    // course teacher who came after the works were started reads the course but none of them.
    await db.exec(`
      INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
      VALUES ('${uuid("f1")}', '${K1}', pg_temp.id('fak_a'), 'Seminar 1', pg_temp.id('vesna'));
      INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by)
      VALUES ('${uuid("f1")}', '${K1}', pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('vesna'));
      INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by)
      VALUES ('${uuid("f1")}', '${K1}', pg_temp.id('fak_a'), pg_temp.id('dora'), pg_temp.id('vesna'));
      INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_by, confirmed_at)
      VALUES (pg_temp.id('fak_a'), pg_temp.id('boris'), 'teacher', pg_temp.id('iva'), now());
      INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
      VALUES ('${K1}', pg_temp.id('fak_a'), pg_temp.id('boris'), 'teacher', now() + interval '1 second');
    `);
    const group = await read(MARKO);
    expect(rowsOf(group)).toEqual(["doc-d1:4"]);
    expect(group.grades[0]).toMatchObject({ assignmentTitle: null, groupName: "Seminar 1" });
    expect(group.anonymousAssignmentIds).toEqual([Z5]);
    expect((await read(BORIS)).grades).toEqual([]);

    // Nothing was written by any of the reads.
    expect(await state()).toEqual(before);

    // After the reveal Z5 is in the list; a student who left the course is not.
    await db.exec(`
      INSERT INTO collaboration.anonymous_grading_event (institution_id, assignment_id, kind, actor_id)
      VALUES (pg_temp.id('fak_a'), '${Z5}', 'revealed', pg_temp.id('vesna'))`);
    const revealed = await read(VESNA);
    expect(rowsOf(revealed)).toEqual(["doc-a:2", "doc-a4:pass", "doc-d1:4", "doc-d5:3"]);
    expect(revealed.anonymousAssignmentIds).toEqual([]);
    await db.exec(`UPDATE institution.course_member SET member_to = now() + interval '1 second'
                    WHERE course_id = '${K1}' AND user_id = '${ANA}'`);
    expect(rowsOf(await read(VESNA))).toEqual(["doc-d1:4", "doc-d5:3"]);
  } finally {
    await running?.close();
    await settled(db);
    await db.close();
  }
});
