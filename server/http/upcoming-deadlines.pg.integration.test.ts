// FUN-ROKOVI-LJUSKA-SRV: the nearest deadlines of the shell over the migrated
// PostgreSQL and the live database roles (ductus_app with a session token),
// through the route's own reader. Personas of db/main/tests/fixtures
// (institution.inc): Vesna teaches K1 (Ana, Dora), Marko K2, Petra K3 at fak-b
// (Tomo); tokens are one letter per person. Every read is counted: one SQL
// statement, whatever the caller and the number of rows. All data invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../test-support/database/index.ts";
import type { WithActor } from "../database/index.ts";

import { createUpcomingDeadlinesReader, type UpcomingDeadline } from "./upcoming-deadlines.ts";

const FIXTURES = new URL("../../db/main/tests/fixtures/", import.meta.url);
const TOKEN = {
  vesna: "A",
  marko: "B",
  iva: "C",
  ana: "D",
  dora: "E",
  boris: "F",
  petra: "I",
  tomo: "J",
} as const;
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const Z3 = "00000000-0000-4000-8000-0000000000a3";
const Z4 = "00000000-0000-4000-8000-0000000019a4";
const Z5 = "00000000-0000-4000-8000-0000000019a5";
const K1 = "00000000-0000-4000-8000-0000000000c1";

/** The fixture without its psql include lines (\ir), which db.exec cannot run. */
const fixture = (name: string) =>
  readFileSync(new URL(name, FIXTURES), "utf8")
    .split("\n")
    .filter((line) => !line.startsWith("\\"))
    .join("\n");

it("reads only the caller's own nearest deadlines, in one SQL statement", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(fixture("institution.inc"));
    await db.exec(fixture("evidence-acceptance.inc"));
    // Z4 of K1 closed yesterday; Z5 of K1 closes in two days.
    await db.exec(`
      SET CONSTRAINTS ALL DEFERRED;
      INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
      SELECT x.id, pg_temp.id('k1'), pg_temp.id('fak_a'), 1, pg_temp.id('vesna')
        FROM (VALUES ('${Z4}'::uuid), ('${Z5}'::uuid)) AS x (id);
      INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type,
        opens_at, due_at, ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
      SELECT x.id, 1, x.title, 'Upute za izmišljeni zadatak.', 'essay', now() - interval '10 days', x.due,
             'prohibited', '{}', 'basic', false, pg_temp.id('vesna')
        FROM (VALUES ('${Z4}'::uuid, 'Z4', now() - interval '1 day'),
                     ('${Z5}'::uuid, 'Z5', now() + interval '2 days')) AS x (id, title, due);
      SET CONSTRAINTS ALL IMMEDIATE;
      SET CONSTRAINTS evidence.evidence_document_current_revision_fkey DEFERRED;`);

    let statements = 0;
    const withActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<Row>(sql: string, args?: readonly unknown[]) {
            statements += 1;
            const { rows } = await db.query<Row>(sql, [...(args ?? [])]);
            return { rows, rowCount: rows.length };
          },
        });
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    const reader = createUpcomingDeadlinesReader(withActor);
    const read = async (who: keyof typeof TOKEN, limit = 5) => {
      const before = statements;
      const answer = await reader(TOKEN[who].repeat(43), limit);
      expect(statements - before).toBe(1);
      return answer;
    };
    const summary = (answer: Awaited<ReturnType<typeof read>>) =>
      answer.status === "ok"
        ? answer.items.map((item: UpcomingDeadline) =>
            item.kind === "review"
              ? `review ${item.title} ${item.pendingCount}`
              : `submission ${item.title}${item.extended ? "+" : ""}`,
          )
        : answer.status;

    // Student: open work by effective deadline, the closed Z4 left out; the limit holds.
    expect(summary(await read("ana"))).toEqual(["submission Z5", "submission Z1"]);
    expect(summary(await read("ana", 1))).toEqual(["submission Z5"]);
    expect(await read("ana")).toMatchObject({
      status: "ok",
      items: [{ courseId: K1, courseName: "K1" }, { assignmentId: Z1 }],
    });
    // Empty: in no course, and a teacher before any submission.
    expect(summary(await read("boris"))).toEqual([]);
    expect(summary(await read("vesna"))).toEqual([]);

    // An extension of the closed Z4 for Dora alone brings it back for her only.
    const extended = await db.query<{ n: string }>(
      `SELECT pg_temp.ask('vesna', $$ SELECT count(*) FROM institution.extend_assignment_deadline(
         '${Z4}'::uuid, {dora}, now() + interval '1 day', 'justified') $$) AS n`,
    );
    expect(extended.rows[0]?.n).toBe("1");
    expect(summary(await read("dora"))).toEqual([
      "submission Z4+",
      "submission Z5",
      "submission Z1",
    ]);
    expect(summary(await read("ana"))).toEqual(["submission Z5", "submission Z1"]);

    // Dora submits Z1; Tomo submits Z3 at fak-b.
    await db.exec(`
      CREATE TEMP TABLE due AS SELECT assignment_id, version_no, due_at FROM institution.assignment_version;
      GRANT SELECT ON due TO PUBLIC;
      SET CONSTRAINTS ALL DEFERRED;
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES
        ('project-d', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('dora'));
      INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash) VALUES
        ('doc-d', pg_temp.id('fak_a'), 'project-d', pg_temp.id('dora'), pg_temp.h('d'));
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
      VALUES ('doc-d', pg_temp.id('fak_a'), 0, NULL, pg_temp.id('dora'), pg_temp.h('d')),
             ('doc-d', pg_temp.id('fak_a'), 1, 0, pg_temp.id('dora'), pg_temp.h('e')),
             ('doc-b', pg_temp.id('fak_b'), 1, 0, pg_temp.id('tomo'), pg_temp.h('t'));
      INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version, project_id,
        document_id, principal_id, revision, content_hash, requested_at)
      VALUES ('00000000-0000-4000-8000-0000000019e1', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-d',
              'doc-d', pg_temp.id('dora'), 1, pg_temp.h('e'), now() - interval '1 hour'),
             ('00000000-0000-4000-8000-0000000019e2', pg_temp.id('fak_b'), pg_temp.id('z3'), 1, 'project-b',
              'doc-b', pg_temp.id('tomo'), 1, pg_temp.h('t'), now() - interval '1 hour');
      INSERT INTO evidence.submission (submission_request_id, institution_id, principal_id, assignment_id,
        assignment_version, revision, artifact_hash, requested_at, due_at, recorded_at)
      SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
             q.content_hash, q.requested_at, v.due_at, q.requested_at + interval '2 seconds'
        FROM evidence.submission_request q
        JOIN due v ON v.assignment_id = q.assignment_id AND v.version_no = q.assignment_version
       WHERE q.id IN ('00000000-0000-4000-8000-0000000019e1', '00000000-0000-4000-8000-0000000019e2');
      SET CONSTRAINTS ALL IMMEDIATE;
      RESET ROLE;`);

    // The submitted work leaves the student's list and waits for the teacher of its course.
    expect(summary(await read("dora"))).toEqual(["submission Z4+", "submission Z5"]);
    expect(summary(await read("vesna"))).toEqual(["review Z1 1"]);
    expect(await read("vesna")).toMatchObject({
      status: "ok",
      items: [{ kind: "review", assignmentId: Z1, courseId: K1 }],
    });
    expect(summary(await read("petra"))).toEqual(["review Z3 1"]);
    expect(await read("petra")).toMatchObject({ items: [{ assignmentId: Z3 }] });

    // Someone else's course, institution or work: nothing.
    expect(summary(await read("marko"))).toEqual([]);
    expect(summary(await read("iva"))).toEqual([]);
    expect(summary(await read("tomo"))).toEqual([]);
    // Without a live session: unauthenticated, still one statement.
    let refused = statements;
    expect(await reader("Z".repeat(43), 3)).toEqual({ status: "unauthenticated" });
    expect(statements - refused).toBe(1);
    refused = statements;
    expect(await reader(TOKEN.ana.repeat(43), 6)).toEqual({ status: "unavailable" });
    expect(statements - refused).toBe(1);
  } finally {
    await db.close();
  }
});
