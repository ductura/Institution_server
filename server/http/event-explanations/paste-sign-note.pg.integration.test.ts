// ZNAK-BILJESKA-IZVOZ-SRV over the real functions: the student's note beside a
// sign is kept as evidence and leaves in the export of the evidence, also
// before the submission; an empty one is refused and changes nothing; the
// teacher of the course, the teacher of the seminar group and the mentor read
// it only while a submission stands. Every value is invented
// (db/main/tests/fixtures).
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { NOTICE } from "../../../test-support/evidence-export/index.ts";
import { unzipStored } from "../../../test-support/portable-record/index.ts";
import type { WithActor } from "../../database/index.ts";
import { verifyEvidenceExport } from "../../evidence/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";
import { createEvidenceExportRouteFor } from "../portable-record/index.ts";

import { createEventExplanationRoutesFor } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const DOCUMENT = "doc-a";
const STUDENT = "D".repeat(43);
const TEACHER = "A".repeat(43);
const GROUP_TEACHER = "B".repeat(43);
const OTHER_STUDENT = "E".repeat(43);
const OTHER_TENANT = "I".repeat(43);
const SIGN = "paste-sign/0a000000-0000-4000-8000-000000000001";
const NOTE = { eventId: SIGN, context: "own_notes", text: "Iz mojih bilježaka s vježbi." };
const PASTE = { eventId: "pastes/0", context: "dictated" };
const TEXT = "d".repeat(64);

type Note = { eventId: string; text: string | null; supersedes: string | null; id?: string };

const cookie = (token: string) => ({ cookie: `__Host-ductus_session=${token}` });

function actingIn(db: TestDatabase): WithActor {
  return async (token, run) => {
    await db.query("SELECT set_config('app.session_token', $1, true)", [token ?? ""]);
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
}

it("keeps the note, exports it, refuses an empty one, and shows it to the teacher after submission", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let close: (() => Promise<void>) | undefined;
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    await db.exec(
      readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
        /^\\ir institution\.inc\r?\n/mu,
        "",
      ),
    );
    const outcome = async (sql: string, args: unknown[] = []) =>
      (await db.query<{ outcome: string }>(sql, args)).rows[0]?.outcome;
    expect(
      await outcome(
        `SELECT pg_temp.call('ana', 'pkg-a', 'zahtjev-1', pg_temp.descriptor(), 0,
           repeat('a', 64), $1, repeat('b', 64)) AS outcome`,
        [TEXT],
      ),
    ).toBe("reserved");

    // Marko teaches Ana's seminar group, not the course.
    await db.exec(`
      INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by)
      VALUES ('00000000-0000-4000-8000-0000000000b1', pg_temp.id('k1'), pg_temp.id('fak_a'), 'Grupa A', pg_temp.id('vesna'));
      INSERT INTO institution.seminar_group_member (group_id, course_id, institution_id, user_id, assigned_by)
      VALUES ('00000000-0000-4000-8000-0000000000b1', pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('vesna'));
      INSERT INTO institution.seminar_group_teacher (group_id, course_id, institution_id, user_id, assigned_by)
      VALUES ('00000000-0000-4000-8000-0000000000b1', pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('vesna'));
    `);

    const withActor = actingIn(db);
    const running = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        ...createEventExplanationRoutesFor({ withActor }),
        createEvidenceExportRouteFor(
          { withActor },
          // Nothing is read from storage: the only segment is not confirmed yet.
          { payloads: { readImmutable: async () => ({ status: "not_found" }) } },
          NOTICE.serverVersion,
        ),
      ],
    });
    close = () => running.close();
    const api = `http://127.0.0.1:${running.port}/api/v1`;
    const url = `${api}/works/${DOCUMENT}/event-explanations`;
    const list = async (token: string) => {
      const response = await fetch(url, { headers: cookie(token) });
      expect(response.status).toBe(200);
      return ((await response.json()) as { explanations: Note[] }).explanations.map(
        ({ eventId, text }) => [eventId, text],
      );
    };
    const post = (token: string, body: unknown) =>
      fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          ...cookie(token),
        },
        body: JSON.stringify(body),
      });
    const exported = async () => {
      const response = await fetch(`${api}/student/works/${DOCUMENT}/evidence-export`, {
        headers: cookie(STUDENT),
      });
      expect(response.status).toBe(200);
      const files = unzipStored(new Uint8Array(await response.arrayBuffer()));
      expect(await verifyEvidenceExport(files)).toMatchObject({ ok: true });
      return JSON.parse(new TextDecoder().decode(files.get("napomene.json"))) as Note[];
    };

    // An empty note is refused and nothing is written: the sign stays unanswered.
    for (const empty of [{}, { text: null }, { text: "\u200B" }, { text: "…" }]) {
      expect((await post(STUDENT, { eventId: SIGN, context: "own_notes", ...empty })).status).toBe(
        422,
      );
    }
    expect(await list(STUDENT)).toEqual([]);

    expect((await post(STUDENT, PASTE)).status).toBe(201);
    const first = await post(STUDENT, NOTE);
    expect(first.status).toBe(201);
    const { explanationId } = (await first.json()) as { explanationId: string };
    // An empty replacement does not take the note away either.
    expect((await post(STUDENT, { ...NOTE, text: null, supersedes: explanationId })).status).toBe(
      422,
    );
    const second = { ...NOTE, text: "Dopuna: izvor je u popisu.", supersedes: explanationId };
    expect((await post(STUDENT, second)).status).toBe(201);

    // Before the submission: the student and the export have the whole trail.
    const all = [
      [PASTE.eventId, null],
      [SIGN, NOTE.text],
      [SIGN, second.text],
    ];
    expect(await list(STUDENT)).toEqual(all);
    expect(await exported()).toMatchObject([
      { eventId: PASTE.eventId, text: null },
      { eventId: SIGN, text: NOTE.text, supersedes: null, id: explanationId },
      { eventId: SIGN, text: second.text, supersedes: explanationId },
    ]);
    // The teachers have only the explanation of the paste, write nothing, and no one else reads.
    expect(await list(TEACHER)).toEqual([[PASTE.eventId, null]]);
    expect(await list(GROUP_TEACHER)).toEqual([[PASTE.eventId, null]]);
    expect((await post(TEACHER, NOTE)).status).toBe(403);
    for (const token of [OTHER_STUDENT, OTHER_TENANT]) {
      expect((await fetch(url, { headers: cookie(token) })).status).toBe(404);
      expect((await post(token, NOTE)).status).toBe(404);
    }

    // Submitted: the teacher reads what the student reads.
    expect(
      await outcome(
        `SELECT pg_temp.ask('ana', $q$ SELECT outcome FROM app.request_submission('doc-a', 1) $q$) AS outcome`,
      ),
    ).toBe("requested");
    expect(await list(TEACHER)).toEqual([[PASTE.eventId, null]]);
    expect(
      await outcome(
        `SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
           (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a'),
           pg_temp.sha($1))) AS outcome`,
        [TEXT],
      ),
    ).toBe("recorded");
    expect(await list(TEACHER)).toEqual(all);
    expect(await list(GROUP_TEACHER)).toEqual(all);
    expect(await list(STUDENT)).toEqual(all);
    // R-4: while the submission stands nothing is added or replaced.
    const locked = await post(STUDENT, { eventId: "pastes/9", context: "own_notes" });
    expect(locked.status).toBe(409);
    expect(await locked.json()).toMatchObject({ code: "conflict" });
    const latest = (
      await db.query<{ id: string }>(
        "SELECT e.id FROM evidence.event_explanation e WHERE e.event_id = $1 AND NOT EXISTS (SELECT 1 FROM evidence.event_explanation n WHERE n.supersedes = e.id)",
        [SIGN],
      )
    ).rows[0]!.id;
    expect((await post(STUDENT, { ...NOTE, supersedes: latest })).status).toBe(409);
    expect(await list(STUDENT)).toEqual(all);

    // Withdrawn: the work is a draft again, and so are the notes beside its signs.
    await db.exec(`
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.signing_key
        (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
      SELECT 'key-a', '1', '00000000-0000-4000-8000-0000000000d1'::uuid, pg_temp.id('fak_a'), 'receipt', 'Ed25519',
        'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
        date_trunc('minute', now()) - interval '1 day';
      INSERT INTO evidence.submission_withdrawal (id, submission_id, institution_id, principal_id, assignment_id,
        withdrawn_at, due_at, key_id, key_version, signed_at, receipt_payload, payload_digest_sha256)
      SELECT gen_random_uuid(), s.id, pg_temp.id('fak_a'), pg_temp.id('ana'), pg_temp.id('z1'),
        now(), now() + interval '1 day', 'key-a', '1', now(), 'izmisljeno-povlacenje',
        encode(sha256(convert_to('izmisljeno-povlacenje', 'UTF8')), 'hex')
        FROM evidence.submission s JOIN evidence.submission_request q ON q.id = s.submission_request_id
       WHERE q.document_id = 'doc-a';
      RESET ROLE;
    `);
    expect(await list(TEACHER)).toEqual([[PASTE.eventId, null]]);
    expect(await list(STUDENT)).toEqual(all);

    // The same work under a mentorship: the mentor, first withdrawn, then submitted.
    const MENTOR = GROUP_TEACHER;
    await db.exec(`
      SET LOCAL ROLE ductus_identity;
      INSERT INTO institution.mentorship (id, institution_id, mentor_id, student_id, work_type)
      VALUES ('00000000-0000-4000-8000-0000000000aa', pg_temp.id('fak_a'), pg_temp.id('marko'), pg_temp.id('ana'), 'bachelor_thesis');
      UPDATE institution.assignment SET course_id = NULL, mentorship_id = '00000000-0000-4000-8000-0000000000aa'
       WHERE id = pg_temp.id('z1');
      RESET ROLE;
    `);
    expect(await list(MENTOR)).toEqual([[PASTE.eventId, null]]);
    await db.exec(`
      SET LOCAL session_replication_role = replica;
      DELETE FROM evidence.submission_withdrawal;
      SET LOCAL session_replication_role = origin;
    `);
    expect(await list(MENTOR)).toEqual(all);
  } finally {
    await close?.();
    await db.close();
  }
});
