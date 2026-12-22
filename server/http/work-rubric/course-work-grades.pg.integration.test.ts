// SRV-OCJENE-KOLEGIJ-POPIS: teacher.course-work-grades.get over HTTP against the migrated
// PostgreSQL. A teacher of the course reads the latest working grade of each graded work, written
// through the per-work routes, with whether it is published; never an older entry, a reason or a
// name, and nothing is written. An administrator, a student, a co-mentor and a teacher of another
// course are 403; another institution's course, an unknown and a malformed id are 404. Every
// person and work is invented (db/main/tests/fixtures/institution.inc).
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive, settled } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createWorkRubricRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
// Tokens of db/main/tests/fixtures/institution.inc: one letter per person, by id.
const TEACHER = "A".repeat(43); // vesna, teacher of K1
const OTHER_TEACHER = "B".repeat(43); // marko, teacher of K2
const ADMIN = "C".repeat(43); // iva, administrator
const OWNER = "D".repeat(43); // ana, student of K1, owner of doc-a
const OTHER_STUDENT = "E".repeat(43); // dora, student of K1
const CO_MENTOR = "F".repeat(43); // boris, co-mentor of doc-a by work grant, student of K2
const OTHER_INSTITUTION = "I".repeat(43); // petra, teacher of K3 at the other institution
const K1 = "00000000-0000-4000-8000-0000000000c1";
const K2 = "00000000-0000-4000-8000-0000000000c2";
const K3 = "00000000-0000-4000-8000-0000000000c3";
const Z1 = "00000000-0000-4000-8000-0000000000a1";

it("lists the latest working grade of each work of the course, to its teacher only", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let running: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    await db.exec(
      readFileSync(new URL("institution.inc", FIXTURES), "utf8").replace(
        /^CREATE EXTENSION IF NOT EXISTS pgtap;\r?\n/mu,
        "",
      ),
    );
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    const ana = (await db.query<{ id: string }>("SELECT pg_temp.id('ana') AS id")).rows[0]!.id;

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
          await db.query("SELECT set_config('app.session_token', '', true)");
        }
      });

    running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createWorkRubricRoutesFor({ withActor }),
    });
    const base = `http://127.0.0.1:${running.port}/api/v1`;
    const send = (method: string, path: string, token: string, payload: unknown) =>
      fetch(`${base}${path}`, {
        method,
        headers: {
          cookie: `__Host-ductus_session=${token}`,
          origin: ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      });
    const list = (token: string | null, courseId = K1) =>
      fetch(`${base}/teacher/courses/${courseId}/work-grades`, {
        headers: token === null ? {} : { cookie: `__Host-ductus_session=${token}` },
      });
    const grades = async () =>
      (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM collaboration.work_grade"))
        .rows[0]?.n;

    // Before any grade the teacher reads an empty list.
    const empty = await list(TEACHER);
    expect(empty.status).toBe(200);
    expect(empty.headers.get("cache-control")).toBe("no-store");
    expect(await empty.json()).toEqual({ official: false, grades: [] });

    // Ana's doc-a on Z1 is submitted, as in work-grade.pg.integration.test.ts.
    await db.exec(`
      SET CONSTRAINTS ALL DEFERRED;
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
      VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
      INSERT INTO evidence.submission_request (
        id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
        revision, content_hash, requested_at
      )
      VALUES ('00000000-0000-4000-8000-000000411e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
              'doc-a', pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour');
      SET CONSTRAINTS ALL IMMEDIATE;
      RESET ROLE;
      INSERT INTO pg_temp.ref VALUES ('z1-due', (SELECT due_at::text FROM institution.assignment_version
        WHERE assignment_id = pg_temp.id('z1') AND version_no = 2));
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.submission (
        submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
        artifact_hash, requested_at, due_at, recorded_at
      )
      SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
             q.content_hash, q.requested_at, (SELECT val::timestamptz FROM pg_temp.ref WHERE name = 'z1-due'),
             q.requested_at + interval '2 seconds'
        FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000411e01';
      RESET ROLE;
      INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
      VALUES (pg_temp.id('k2'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
      SET LOCAL ROLE ductus_identity;
      INSERT INTO institution.work_grant (institution_id, assignment_id, student_id, grantee_id, kind, actions,
                                          valid_from, valid_to, granted_by)
      VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('boris'), 'co_mentor',
              '{read_text,comment}', now() - interval '1 day', now() + interval '1 day', pg_temp.id('vesna'));
      RESET ROLE;
    `);

    // The teacher writes a draft 4, publishes 3 with the justification, then drafts 5.
    const put = (payload: unknown) => send("PUT", "/teacher/works/doc-a/grade", TEACHER, payload);
    expect((await put({ grade: "4", reason: null, publish: false })).status).toBe(200);
    expect(
      (
        await send("POST", "/teacher/works/doc-a/assessment-publication", TEACHER, {
          rubricVersion: 0,
          selectedLevels: [],
          feedback: "Izmišljeno obrazloženje.",
        })
      ).status,
    ).toBe(200);
    expect((await put({ grade: "3", reason: "Izmišljeni razlog.", publish: true })).status).toBe(
      200,
    );
    const published = await list(TEACHER);
    expect(await published.json()).toEqual({
      official: false,
      grades: [
        {
          assignmentId: Z1,
          documentId: "doc-a",
          studentId: ana,
          grade: "3",
          published: true,
          recordedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u),
        },
      ],
    });
    const draft = (await (
      await put({ grade: "5", reason: "Izmišljeni ponovni pregled.", publish: false })
    ).json()) as { current: { recordedAt: string } };

    // The list follows the latest entry; no older grade, reason or author goes with it.
    const latest = await list(TEACHER);
    const latestText = await latest.text();
    expect(JSON.parse(latestText)).toEqual({
      official: false,
      grades: [
        {
          assignmentId: Z1,
          documentId: "doc-a",
          studentId: ana,
          grade: "5",
          published: false,
          recordedAt: draft.current.recordedAt,
        },
      ],
    });
    expect(latestText).not.toMatch(/razlog|pregled|authorId|reason|"3"|"4"/iu);
    // An upper case id names the same course.
    expect(await (await list(TEACHER, K1.toUpperCase())).json()).toEqual(JSON.parse(latestText));

    // Refusals: the relation decides (C-23). Nothing of the course reaches them.
    const before = await grades();
    for (const token of [OTHER_TEACHER, ADMIN, OWNER, OTHER_STUDENT, CO_MENTOR]) {
      const refused = await list(token);
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ code: "forbidden" });
    }
    expect((await list(TEACHER, K2)).status).toBe(403);
    expect(await (await list(OTHER_TEACHER, K2)).json()).toEqual({ official: false, grades: [] });
    for (const [token, courseId] of [
      [OTHER_INSTITUTION, K1],
      [TEACHER, K3],
      [TEACHER, "00000000-0000-4000-8000-0000000004c9"],
      [TEACHER, "k1"],
      [TEACHER, `${K1}x`],
      [TEACHER, encodeURIComponent(` ${K1}`)],
    ] as const) {
      const refused = await list(token, courseId);
      expect(refused.status).toBe(404);
      expect(await refused.json()).toMatchObject({ code: "not_found" });
    }
    expect((await list(null)).status).toBe(401);
    expect((await list("X".repeat(43))).status).toBe(401);
    expect(await grades()).toBe(before);
  } finally {
    await running?.close();
    await settled(db);
    await db.close();
  }
});
