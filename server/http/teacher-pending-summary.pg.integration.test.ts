// NTE-PLO-1-SRV: what waits for a teacher over the migrated PostgreSQL and the
// live database roles (ductus_app with a session token), through the port's own
// reader. Personas of db/main/tests/fixtures: Vesna teaches K1 (Ana, Dora),
// Marko K2 and mentors Ana's thesis. Who reads which row is pinned in
// db/main/tests/428-teacher-pending-summary.sql; here the statements of the
// port and the shape of its answer. All data invented.
import { readFileSync } from "node:fs";

import { Value } from "@sinclair/typebox/value";
import { expect, it } from "vitest";

import { createTestDatabase } from "../../test-support/database/index.ts";
import { PendingSummaryBody } from "../contracts/index.ts";
import { createPendingSummaryReader, type WithActor } from "../database/index.ts";

const FIXTURES = new URL("../../db/main/tests/fixtures/", import.meta.url);
const TOKEN = { vesna: "A", marko: "B", ana: "D" } as const;
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const ZM1 = "00000000-0000-4000-8000-0000000000b1";

/** Ana's thesis under Marko (ms1): its deadline passed yesterday, submitted an hour ago. */
const LATE_THESIS = `
  INSERT INTO institution.assignment_version (
    assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
    ai_purposes, evidence_profile, import_allowed, created_by)
  VALUES (pg_temp.id('zm1'), 2, 'ZM1', 'Upute za izmišljeni mentorski rad.', 'master_thesis',
          now() - interval '2 days', now() - interval '1 day', 'partially_allowed',
          '{proofreading}', 'extended', false, pg_temp.id('marko'));
  UPDATE institution.assignment SET current_version = 2 WHERE id = pg_temp.id('zm1');
  SET CONSTRAINTS ALL DEFERRED;
  INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
  VALUES ('project-thesis', pg_temp.id('fak_a'), pg_temp.id('zm1'), pg_temp.id('ana'));
  INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
  VALUES ('doc-thesis', pg_temp.id('fak_a'), 'project-thesis', pg_temp.id('ana'), pg_temp.h('d'));
  INSERT INTO evidence.document_revision (
    document_id, institution_id, revision, base_revision, principal_id, content_hash)
  VALUES ('doc-thesis', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('ana'), pg_temp.h('d')),
         ('doc-thesis', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('e'));
  INSERT INTO evidence.submission_request (
    id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
    revision, content_hash, requested_at)
  VALUES ('00000000-0000-4000-8000-000000428e02', pg_temp.id('fak_a'), pg_temp.id('zm1'), 2,
          'project-thesis', 'doc-thesis', pg_temp.id('ana'), 1, pg_temp.h('e'),
          now() - interval '1 hour');
  INSERT INTO evidence.submission (
    submission_request_id, institution_id, principal_id, assignment_id, assignment_version,
    revision, artifact_hash, requested_at, due_at, recorded_at)
  SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
         q.content_hash, q.requested_at, v.due_at, q.requested_at + interval '2 seconds'
    FROM evidence.submission_request q
    JOIN institution.assignment_version v
      ON v.assignment_id = q.assignment_id AND v.version_no = q.assignment_version
   WHERE q.id = '00000000-0000-4000-8000-000000428e02';
  SET CONSTRAINTS ALL IMMEDIATE;`;

const fixture = (name: string) =>
  readFileSync(new URL(name, FIXTURES), "utf8")
    .split("\n")
    .filter((line) => !line.startsWith("\\"))
    .join("\n");

it("gives the teacher the waiting question and request, the mentor the late thesis, and nobody else them", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(fixture("institution.inc"));
    await db.exec(fixture("mentorship.inc"));
    await db.exec(fixture("evidence-acceptance.inc"));
    const withActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<Row>(sql: string, args?: readonly unknown[]) {
            const { rows } = await db.query<Row>(sql, [...(args ?? [])]);
            return { rows, rowCount: rows.length };
          },
        });
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    const reader = createPendingSummaryReader(withActor);
    const read = (who: keyof typeof TOKEN) => reader(TOKEN[who].repeat(43));
    const none = { total: 0, items: [] };
    const empty = {
      works: { ...none, late: 0 },
      deadlineRequests: none,
      mentorshipRequests: none,
      questions: none,
    };
    expect(await read("vesna")).toEqual({ status: "ok", summary: empty, withheld: false });

    await db.query(
      `SELECT pg_temp.ask('ana', $$ SELECT count(*) FROM
         collaboration.create_work_message('doc-a', 'Izmišljeno pitanje?') $$)`,
    );
    await db.query(
      `INSERT INTO institution.deadline_request
         (institution_id, assignment_id, student_id, kind, proposed_at, reason)
       VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('ana'), 'extension',
               now() + interval '40 days', 'Izmišljeni razlog.')`,
    );
    const answer = await read("vesna");
    expect(answer.status).toBe("ok");
    if (answer.status !== "ok") return;
    expect(Value.Check(PendingSummaryBody, answer.summary)).toBe(true);
    expect(answer.summary.questions).toMatchObject({
      total: 1,
      items: [{ assignmentId: Z1, documentId: "doc-a", title: "Z1" }],
    });
    expect(answer.summary.deadlineRequests).toMatchObject({
      total: 1,
      items: [{ assignmentId: Z1, kind: "extension" }],
    });
    // No text of the message or the request, and no account id of a student.
    expect(JSON.stringify(answer.summary)).not.toMatch(/pitanje|razlog|studentId/iu);

    expect(await read("marko")).toEqual({ status: "ok", summary: empty, withheld: false });
    // The mentor gets the late thesis; the teacher of the course does not.
    await db.exec(LATE_THESIS);
    const mentor = await read("marko");
    expect(mentor.status).toBe("ok");
    if (mentor.status !== "ok") return;
    expect(Value.Check(PendingSummaryBody, mentor.summary)).toBe(true);
    expect(mentor.summary).toMatchObject({
      ...empty,
      works: {
        total: 1,
        late: 1,
        items: [
          { assignmentId: ZM1, documentId: "doc-thesis", courseName: null, afterDeadline: true },
        ],
      },
    });
    expect(await read("vesna")).toMatchObject({ summary: { works: empty.works } });
    expect(await read("ana")).toEqual({ status: "forbidden" });
    expect(await reader("Z".repeat(43))).toEqual({ status: "unauthenticated" });
  } finally {
    await db.close();
  }
}, 120_000);
