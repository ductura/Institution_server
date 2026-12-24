// IP-13a (docs/contracts/work-team-v1.md, "Zajednički dokument") over real
// HTTP: the records of a team's shared document in the list of openings, the
// workspace and the archive. A current member reads what the holder reads; a
// former member reads what was made while they were in the team; a return to
// the team gives everything again. pgTAP 503 covers the database side. Every
// person, id and text is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../test-support/database/index.ts";
import type { WithActor } from "../database/index.ts";

import { createDatabases } from "./databases.ts";
import {
  createLayers,
  createStudentAccessLogRouteFor,
  createStudentArchiveRouteFor,
  createStudentMyAssignmentsRouteFor,
} from "./index.ts";
import { type Running, startServer } from "./start.ts";

const FIXTURES = new URL("../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", FIXTURES), "utf8");
const evidence = readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
  /^\\ir institution\.inc\r?\n/mu,
  "",
);
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const ORIGIN = "https://demo-fakultet.invalid";
/** A five-minute window n hours after everything the server's own clock writes here. */
const HOUR = (n: number) =>
  `date_bin('5 minutes', now(), '2000-01-01Z') + interval '1 hour' * ${n}`;

it("gives a member every record of the shared document, a former member those of their time", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(institution);
    await db.exec(evidence);
    await db.exec(`
      INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
      VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
      INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
      SELECT pg_temp.id('z1'), 2, pg_temp.id(s.who), pg_temp.id('fak_a')
        FROM (VALUES ('dora'), ('boris')) AS s (who);
      SET LOCAL ROLE ductus_identity;
      INSERT INTO institution.assignment_team_setting
        (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
      VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
      RESET ROLE;
    `);
    const one = async (sql: string, values: readonly unknown[] = []) =>
      (await db.query<{ value: string | null }>(sql, [...values])).rows[0]?.value;
    const ask = (actor: string, sql: string) =>
      one("SELECT pg_temp.ask($1, $2) AS value", [actor, sql]);

    expect(await ask("ana", "SELECT 'ok' FROM app.team_action({z1}, 'create', NULL)")).toBe("ok");
    const team = await one(
      "SELECT team_id::text AS value FROM institution.work_team_members_now(pg_temp.id('z1')) LIMIT 1",
    );
    expect(await ask("dora", `SELECT 'ok' FROM app.team_action({z1}, 'join', '${team}')`)).toBe(
      "ok",
    );
    expect(await ask("ana", "SELECT outcome FROM app.open_student_work({z1}, true)")).toBe(
      "opened",
    );
    expect(
      await one(
        `SELECT pg_temp.call('ana', 'pkg-a', 'request-a',
           pg_temp.descriptor(p_package => 'pkg-a', p_document => 'doc-a',
             p_segment => 'segment-a', p_hash => repeat('b', 64)),
           0, repeat('a', 64), 'prvi', repeat('b', 64)) AS value`,
      ),
    ).toBe("reserved");
    /** The member submits the shared document as it stands. */
    const submit = async (actor: string) => {
      const request = await ask(
        actor,
        "SELECT submission_request_id::text FROM app.request_submission('doc-a', 1)",
      );
      return ask(
        actor,
        `SELECT outcome FROM app.record_submission('${request}', pg_temp.sha('prvi'))`,
      );
    };
    expect(await submit("dora")).toBe("recorded");
    const opened = (at: string) =>
      db.exec(`INSERT INTO audit.access_log
          (institution_id, document_id, assignment_id, owner_id, reader_id, reader_role, surface, opened_at)
        VALUES (pg_temp.id('fak_a'), 'doc-a', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'),
          'teacher', 'process_summary', ${at})`);
    const event = (who: string, action: "join" | "leave", at: string) =>
      db.exec(`INSERT INTO institution.work_team_member_event
          (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role, at)
        VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), '${team}', pg_temp.id('${who}'), '${action}',
          pg_temp.id('${who}'), 'student', ${at})`);

    const { rows } = await db.query<{ name: string; token: string }>("SELECT name, token FROM tok");
    const tokens = new Map(rows.map(({ name, token }) => [name, token]));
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
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        createStudentAccessLogRouteFor({ withActor }),
        createStudentArchiveRouteFor({ withActor }),
        createStudentMyAssignmentsRouteFor({ withActor }),
      ],
    });
    const get = async <Body>(actor: string, path: string) => {
      const response = await fetch(`http://127.0.0.1:${server!.port}/api/v1/student/${path}`, {
        headers: {
          cookie: `__Host-ductus_session=${tokens.get(actor)}`,
          "sec-fetch-site": "same-origin",
        },
      });
      return { status: response.status, body: (await response.json()) as Body };
    };
    /** The number of openings, the submissions of the archived work, the state of the assignment. */
    const records = async (actor: string) => {
      const log = await get<{ entries?: unknown[] }>(actor, "works/doc-a/access-log");
      const archive = await get<{ works: { workId: string; submissions: unknown[] }[] }>(
        actor,
        "archive",
      );
      const mine = await get<{ assignments: { assignmentId: string; workState: string }[] }>(
        actor,
        "my-assignments",
      );
      return {
        openings: log.status === 200 ? log.body.entries?.length : log.status,
        submissions:
          archive.body.works.find(({ workId }) => workId === "doc-a")?.submissions.length ?? null,
        state: mine.body.assignments.find(({ assignmentId }) => assignmentId === Z1)?.workState,
      };
    };

    await opened(HOUR(1));
    const member = { openings: 1, submissions: 1, state: "submitted" };
    expect(await records("ana"), "the holder").toEqual(member);
    expect(await records("dora"), "a member").toEqual(member);
    const outside = { openings: 404, submissions: null, state: "not_started" };
    expect(await records("boris"), "outside the team").toEqual(outside);

    await event("dora", "leave", HOUR(2));
    await opened(HOUR(3));
    expect(await records("dora"), "a former member").toEqual({ ...member, state: "not_started" });
    expect(await records("ana"), "the holder").toEqual({ ...member, openings: 2 });

    await event("dora", "join", HOUR(4));
    expect(await records("dora"), "a member again").toEqual({ ...member, openings: 2 });

    await event("ana", "leave", HOUR(5));
    await opened(HOUR(6));
    expect(await records("ana"), "a former holder").toEqual({
      openings: 2,
      submissions: 1,
      state: "not_started",
    });
    expect(await records("dora"), "a member without the holder").toEqual({
      ...member,
      openings: 3,
    });
  } finally {
    await server?.close();
    await db.close();
  }
});
