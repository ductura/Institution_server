// IP-13a (docs/contracts/work-team-v1.md, "Zajednički dokument") over real
// HTTP: a team's shared document is read by its current members only, in the
// state of the assignment, the writing pace and one version of the work. An
// individual work stays its owner's. Every current member reads what the holder
// reads, also after the holder left the team.
// pgTAP 502 covers the database side. Every person, id and text is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../test-support/database/index.ts";
import type { WithActor } from "../database/index.ts";

import { createDatabases } from "./databases.ts";
import { createLayers, createWritingPaceRouteFor, STORAGE_NOT_CONFIGURED } from "./index.ts";
import { type Running, startServer } from "./start.ts";
import { createStudentAssignmentsProgressRouteFor } from "./student-assignments-progress.ts";
import { createWorkVersionRouteFor } from "./time-machine/index.ts";

const FIXTURES = new URL("../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", FIXTURES), "utf8");
const evidence = readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
  /^\\ir institution\.inc\r?\n/mu,
  "",
);
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const DOMAIN = "00000000-0000-4000-8000-0000000000d1";
const ORIGIN = "https://demo-fakultet.invalid";
const body = (text: string) =>
  JSON.stringify({
    nodes: [
      {
        children: [{ marks: [], text, type: "text" }],
        id: "00000000-0000-4000-8000-000000000000",
        type: "paragraph",
      },
    ],
    schemaVersion: 1,
  });
const SHARED = "Izmišljeni zajednički tekst";
const OWN = "Izmišljeni vlastiti tekst";

it("answers the reads of a shared document to its current members only", async () => {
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
    const team = () =>
      one(
        "SELECT team_id::text AS value FROM institution.work_team_members_now(pg_temp.id('z1')) LIMIT 1",
      );
    /** Writes revision 1 of a package and keeps its text for a reconstruction. */
    const write = async (actor: string, name: string, payload: string, text: string) => {
      expect(
        await one(
          `SELECT pg_temp.call($1, 'pkg-' || $2, 'request-' || $2,
             pg_temp.descriptor(p_package => 'pkg-' || $2, p_document => 'doc-' || $2,
               p_segment => 'segment-' || $2, p_hash => repeat($3, 64)),
             0, repeat('a', 64), $4, repeat($3, 64)) AS value`,
          [actor, name, payload, text],
        ),
      ).toBe("reserved");
      expect(
        await one(
          `SELECT pg_temp.ask_as('ductus_worker', 'anon', format(
             'SELECT app.worker_record_reconstruction_checkpoint(%L::uuid, %L, 1, %L, %L)',
             $1::text, 'pkg-' || $2, repeat($3, 64), $4::text)) AS value`,
          [DOMAIN, name, payload, text],
        ),
      ).toBe("recorded");
    };

    expect(await ask("ana", "SELECT 'ok' FROM app.team_action({z1}, 'create', NULL)")).toBe("ok");
    const join = `SELECT 'ok' FROM app.team_action({z1}, 'join', '${await team()}')`;
    expect(await ask("dora", join)).toBe("ok");
    expect(await ask("ana", "SELECT outcome FROM app.open_student_work({z1}, true)")).toBe(
      "opened",
    );
    await write("ana", "a", "b", body(SHARED));

    await db.exec(`
      SET CONSTRAINTS ALL DEFERRED;
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
      VALUES ('project-boris', pg_temp.id('fak_a'), pg_temp.id('z1'), pg_temp.id('boris'));
      INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
      VALUES ('doc-boris', pg_temp.id('fak_a'), 'project-boris', pg_temp.id('boris'), pg_temp.h('a'));
      INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
      VALUES ('doc-boris', pg_temp.id('fak_a'), 0, pg_temp.id('boris'), pg_temp.h('a'));
      INSERT INTO evidence.package
        (id, institution_id, evidence_domain_id, document_id, project_id, principal_id, evidence_profile_id, max_payload_bytes)
      VALUES ('pkg-boris', pg_temp.id('fak_a'), '${DOMAIN}', 'doc-boris', 'project-boris', pg_temp.id('boris'), 'standard-v1', 2097152);
      RESET ROLE;
    `);
    await write("boris", "boris", "c", body(OWN));
    await db.exec("SET CONSTRAINTS ALL IMMEDIATE");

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
        createStudentAssignmentsProgressRouteFor({ withActor }),
        createWritingPaceRouteFor({ withActor }),
        createWorkVersionRouteFor({ withActor }, { payloads: STORAGE_NOT_CONFIGURED }),
      ],
    });
    const get = async (actor: string, path: string) => {
      const response = await fetch(`http://127.0.0.1:${server!.port}/api/v1/${path}`, {
        headers: {
          cookie: `__Host-ductus_session=${tokens.get(actor)}`,
          "sec-fetch-site": "same-origin",
        },
      });
      return { status: response.status, text: await response.text() };
    };
    /** Words and last edit in the state of the assignment, words of the pace, and the version. */
    const reads = async (actor: string, document: string, text: string) => {
      const progress = await get(actor, "student/assignment-progress");
      const pace = await get(actor, `student/assignments/${Z1}/writing-pace`);
      const version = await get(actor, `works/${document}/versions/1`);
      const { assignments } = JSON.parse(progress.text) as {
        assignments: {
          assignmentId: string;
          wordCount: number | null;
          lastEditedAt: string | null;
        }[];
      };
      const words = (JSON.parse(pace.text) as { wordsNow?: number }).wordsNow;
      const state = assignments.find(({ assignmentId }) => assignmentId === Z1);
      return {
        progress: state?.wordCount,
        edited: state?.lastEditedAt !== null,
        pace: pace.status === 200 ? words : pace.status,
        version: version.status === 200 ? version.text.includes(text) : version.status,
      };
    };

    const shared = { progress: 3, edited: true, pace: 3, version: true };
    const none = { progress: null, edited: false, pace: 0, version: 404 };
    expect(await reads("ana", "doc-a", SHARED), "the holder").toEqual(shared);
    expect(await reads("dora", "doc-a", SHARED), "a member").toEqual(shared);
    expect((await get("boris", "works/doc-a/versions/1")).status, "outside the team").toBe(404);

    expect(await ask("ana", "SELECT 'ok' FROM app.team_action({z1}, 'leave', NULL)")).toBe("ok");
    expect(await reads("ana", "doc-a", SHARED), "a former member").toEqual(none);
    expect(await reads("dora", "doc-a", SHARED), "a member without the holder").toEqual(shared);
    expect(await ask("ana", join)).toBe("ok");
    expect(await reads("ana", "doc-a", SHARED), "a member again").toEqual(shared);

    expect(await ask("dora", "SELECT 'ok' FROM app.team_action({z1}, 'leave', NULL)")).toBe("ok");
    expect(await reads("dora", "doc-a", SHARED), "a member who left").toEqual(none);
    expect(await reads("ana", "doc-a", SHARED), "the holder alone").toEqual(shared);

    expect(await reads("boris", "doc-boris", OWN), "an individual work").toEqual(shared);

    await db.exec(`
      UPDATE institution.course_member SET member_to = now()
       WHERE course_id = pg_temp.id('k1') AND user_id = pg_temp.id('ana')`);
    const left = await reads("ana", "doc-a", SHARED);
    expect(left, "a holder who left the course").toMatchObject({ pace: 404, version: 404 });
    expect(left.progress, "a holder who left the course").toBeUndefined();
  } finally {
    await server?.close();
    await db.close();
  }
});
