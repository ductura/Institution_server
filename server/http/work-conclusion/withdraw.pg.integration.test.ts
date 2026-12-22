import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";
import { createNotificationsRoutesFor } from "../notifications/index.ts";

import { createWorkConclusionRoutesFor } from "./index.ts";

// ED-PREDANO-STUDENT-OSVRT-SRV over HTTP on PostgreSQL: publish, withdraw and publish again, with
// what each person reads and is told at every step. The rules themselves are pgTAP's
// (db/main/tests/449-work-conclusion-withdrawal.sql) and the races are in tests/db. Every person,
// work and text is invented.
const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institutionFixture = () =>
  readFileSync(new URL("institution.inc", FIXTURES), "utf8").replace(
    /^CREATE EXTENSION IF NOT EXISTS pgtap;\r?\n/mu,
    "",
  );

const ORIGIN = "https://ductura.example.invalid";
const WORK = "doc-a";
const TEACHER = "A".repeat(43); // Vesna, teacher of K1
const OTHER_TEACHER = "B".repeat(43); // Marko, teacher of K1 from the day before
const STUDENT = "D".repeat(43); // Ana, the student of doc-a
const OTHER_STUDENT = "E".repeat(43); // Dora
const OTHER_TENANT = "I".repeat(43); // Petra, another institution

type Pkg = { id: string; version: number; text: string };
type State = { draft: { text: string; rev: number } | null; published: Pkg | null };
type Notices = { notifications: { kind: string; targetId: string; documentId: string }[] };

it("withdraws a published review, tells the student and publishes again, over HTTP on PostgreSQL", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(institutionFixture());
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    await db.exec(`
      INSERT INTO institution.course_member (course_id, institution_id, user_id, role, member_from)
      VALUES ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-00000000000a',
              '00000000-0000-4000-8000-000000000102', 'teacher', now() - interval '1 day')`);
    // Ana's doc-a is submitted (as 356-work-conclusion.sql); publication needs a submitted work.
    await db.exec(`
      -- The harness runs the whole test in one transaction, so SET LOCAL holds until RESET ROLE.
      -- The due instant is read before the role changes (as 356): the evidence role reads no
      -- institution table.
      CREATE TEMP TABLE due AS
      SELECT due_at AS z1_due FROM institution.assignment_version
       WHERE assignment_id = pg_temp.id('z1') AND version_no = 2;
      GRANT SELECT ON due TO PUBLIC;
      SET CONSTRAINTS ALL DEFERRED;
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
      VALUES ('doc-a', pg_temp.id('fak_a'), 1, 0, pg_temp.id('ana'), pg_temp.h('g'));
      INSERT INTO evidence.submission_request (
        id, institution_id, assignment_id, assignment_version, project_id, document_id, principal_id,
        revision, content_hash, requested_at
      )
      VALUES ('00000000-0000-4000-8000-000000449e01', pg_temp.id('fak_a'), pg_temp.id('z1'), 2, 'project-a',
              'doc-a', pg_temp.id('ana'), 1, pg_temp.h('g'), now() - interval '1 hour');
      INSERT INTO evidence.submission (
        submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
        artifact_hash, requested_at, due_at, recorded_at
      )
      SELECT q.id, q.institution_id, q.principal_id, q.assignment_id, q.assignment_version, q.revision,
             q.content_hash, q.requested_at,
             (SELECT z1_due FROM due),
             q.requested_at + interval '2 seconds'
        FROM evidence.submission_request q WHERE q.id = '00000000-0000-4000-8000-000000449e01';
      SET CONSTRAINTS ALL IMMEDIATE;
      RESET ROLE;`);
    const withActor: WithActor = (token, run) =>
      exclusive(db, async () => {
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
      });
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        ...createWorkConclusionRoutesFor({ withActor }),
        ...createNotificationsRoutesFor({ withActor }),
      ],
    });
    try {
      const base = `http://127.0.0.1:${server.port}/api/v1`;
      const teacher = `${base}/teacher/works/${WORK}/conclusion`;
      const read = (url: string, token?: string) =>
        fetch(url, {
          headers: token === undefined ? {} : { cookie: `__Host-ductus_session=${token}` },
        });
      const write = (method: string, url: string, body: unknown, token?: string) =>
        fetch(url, {
          method,
          headers: {
            ...(token === undefined ? {} : { cookie: `__Host-ductus_session=${token}` }),
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });
      const withdraw = (expectedPackageId: string, token?: string) =>
        write("POST", `${teacher}/withdraw`, { expectedPackageId }, token);
      const publish = async (rev: number, token = TEACHER) =>
        (
          (await (await write("POST", `${teacher}/packages`, { rev }, token)).json()) as {
            package: Pkg;
          }
        ).package;
      const state = async (token = TEACHER) =>
        (await (await read(`${teacher}/draft`, token)).json()) as State;
      /** The statuses of the student's two reads and the teachers' export. */
      const reads = async () => [
        (await read(`${base}/works/${WORK}/conclusion`, STUDENT)).status,
        (await read(`${base}/works/${WORK}/conclusion/export`, STUDENT)).status,
        (await read(`${teacher}/export`, OTHER_TEACHER)).status,
      ];
      const told = async (token = STUDENT) => {
        const answer = await read(`${base}/notifications/work-conclusions`, token);
        expect(answer.status).toBe(200);
        const raw = await answer.text();
        // Neither a text of a review nor a teacher is in a notice.
        expect(raw).not.toMatch(/osvrt\b|vesna|marko/iu);
        return (JSON.parse(raw) as Notices).notifications.map(({ kind, documentId }) => {
          expect(documentId).toBe(WORK);
          return kind;
        });
      };
      const chain = async () =>
        (
          await db.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM collaboration.work_conclusion_publication",
          )
        ).rows[0]!.n;

      const saved = await write(
        "PUT",
        `${teacher}/draft`,
        { text: "Završni osvrt.", rev: null },
        TEACHER,
      );
      const { rev } = ((await saved.json()) as State).draft!;
      expect((await withdraw("00000000-0000-4000-8000-00000000c1ff", TEACHER)).status).toBe(409);
      const first = await publish(rev);
      expect(first.version).toBe(1);
      expect(await reads()).toEqual([200, 200, 200]);
      expect(await told()).toEqual(["work_conclusion_published"]);

      // Only a teacher of the work withdraws; the others read the same 404 as for no work at all.
      for (const token of [STUDENT, OTHER_STUDENT, OTHER_TENANT]) {
        const refused = await withdraw(first.id, token);
        expect(refused.status).toBe(404);
        const unknown = await write(
          "POST",
          `${base}/teacher/works/doc-nepostojeci/conclusion/withdraw`,
          { expectedPackageId: first.id },
          token,
        );
        const known = (await refused.json()) as Record<string, unknown>;
        const none = (await unknown.json()) as Record<string, unknown>;
        expect({ ...none, requestId: null }).toEqual({ ...known, requestId: null });
      }
      expect((await withdraw(first.id)).status).toBe(401);
      expect((await withdraw("00000000-0000-4000-8000-00000000c1ff", TEACHER)).status).toBe(409);
      expect(await chain()).toBe(1);

      // Another teacher of the work withdraws; the draft of the first one stays.
      const gone = await withdraw(first.id, OTHER_TEACHER);
      expect(gone.status).toBe(200);
      expect(await gone.json()).toEqual({ draft: null, published: null });
      expect(await reads()).toEqual([404, 404, 404]);
      const left = await state();
      expect(left).toMatchObject({ draft: { text: "Završni osvrt." }, published: null });
      const view = await (await read(teacher, TEACHER)).json();
      expect(view).toMatchObject({ draft: { text: "Završni osvrt." }, published: null });
      expect(await told()).toEqual(["work_conclusion_withdrawn"]);

      // The same withdrawal again and a late repeat of the publication change nothing.
      expect((await withdraw(first.id, OTHER_TEACHER)).status).toBe(200);
      expect((await write("POST", `${teacher}/packages`, { rev }, TEACHER)).status).toBe(409);
      expect(await chain()).toBe(2);
      expect(await told()).toEqual(["work_conclusion_withdrawn"]);

      // The same text again is the next version, with its own notice, newest first.
      const second = await publish(left.draft!.rev);
      expect(second).toMatchObject({ version: 2, text: "Završni osvrt." });
      expect(second.id).not.toBe(first.id);
      expect(await reads()).toEqual([200, 200, 200]);
      expect(await told()).toEqual(["work_conclusion_published", "work_conclusion_withdrawn"]);
      // A screen that still shows the withdrawn version withdraws nothing.
      expect((await withdraw(first.id, OTHER_TEACHER)).status).toBe(409);
      expect((await state()).published).toMatchObject({ id: second.id });
      for (const token of [TEACHER, OTHER_TEACHER, OTHER_STUDENT, OTHER_TENANT]) {
        expect(await told(token)).toEqual([]);
      }
      expect((await read(`${base}/notifications/work-conclusions`)).status).toBe(401);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
