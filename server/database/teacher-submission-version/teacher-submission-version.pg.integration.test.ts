import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { canonicalizeJcs, verifyVersionedDocumentSnapshot } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";

import { createTeacherSubmissionVersion } from "./index.ts";

// SRV-PREDANO-7: the course teacher's read of a submitted version against the
// migrated database, not a mock: the real app.teacher_work_get,
// app.teacher_submission_history, app.assignment_submissions and
// app.read_work_export decide. Ana (student of K1) owns doc-a of the assignment
// z1 of K1; Vesna teaches K1, Marko teaches K2 (no course of Ana's), Petra and
// Tomo are of another institution. Every person, key and text is invented.
const fixtures = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const fixture = (name: string) => readFileSync(new URL(`${name}.inc`, fixtures), "utf8");
const text = (words: string, id: string) =>
  `{"nodes":[{"children":[{"marks":[],"text":"${words}","type":"text"}],"id":"${id}","type":"paragraph"}],"schemaVersion":1}`;
const first = text("Izmišljena prva runda.", "a0000000-0000-4000-8000-000000000001");
const second = text("Izmišljena druga runda.", "a0000000-0000-4000-8000-000000000002");

function actingIn(db: TestDatabase): WithActor {
  return async (actor, read) => {
    const { rows } = await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [
      actor,
    ]);
    await db.exec("SET LOCAL ROLE ductus_app");
    try {
      await db.query("SELECT set_config('app.session_token', $1, true)", [rows[0]?.token ?? ""]);
      return await read({
        async query<Row>(sql: string, parameters?: readonly unknown[]) {
          const { rows } = await db.query<Row>(
            sql,
            parameters === undefined ? undefined : [...parameters],
          );
          return { rows, rowCount: rows.length };
        },
      });
    } finally {
      await db.exec("RESET ROLE");
    }
  };
}

async function outcome(db: TestDatabase, sql: string, parameters?: unknown[]) {
  return (await db.query<{ outcome: string }>(sql, parameters)).rows[0]?.outcome;
}

it("gives a submitted version, live or returned, only to a teacher of the course", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(
      fixture("evidence-acceptance").replace(/^\\ir institution\.inc$/mu, () =>
        fixture("institution"),
      ),
    );
    const submit = async (revision: number, attempt: number, document: string) => {
      expect(
        await outcome(
          db,
          `SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.request_submission(%L, %s)', 'doc-a', $1::int)) AS outcome`,
          [revision],
        ),
      ).toBe("requested");
      expect(
        await outcome(
          db,
          `SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
             (SELECT id FROM evidence.submission_request WHERE document_id = 'doc-a' AND attempt = $1::int),
             pg_temp.sha($2))) AS outcome`,
          [attempt, document],
        ),
      ).toBe("recorded");
    };

    const route = createTeacherSubmissionVersion(actingIn(db));
    const readAs = (actor: string, revision: number) => route.get(actor, "doc-a", revision);

    // Revision 1 is saved; before it is submitted it is no version.
    expect(
      await outcome(
        db,
        `SELECT pg_temp.call('ana', 'pkg-a', 'zahtjev-1', pg_temp.descriptor(), 0, repeat('a', 64), $1, repeat('b', 64)) AS outcome`,
        [first],
      ),
    ).toBe("reserved");
    expect(await readAs("vesna", 1)).toEqual({ status: "not_found" });

    // Round 1 submits revision 1, Vesna returns it, round 2 submits revision 2.
    await submit(1, 1, first);
    expect(
      await outcome(
        db,
        `SELECT pg_temp.ask('vesna', $q$ SELECT outcome FROM app.return_work_for_revision('doc-a', 'Izmišljeni komentar za doradu.', NULL) $q$) AS outcome`,
      ),
    ).toBe("returned");
    expect(
      await outcome(
        db,
        `SELECT pg_temp.call('ana', 'pkg-a', 'zahtjev-2',
           pg_temp.descriptor(p_segment => 'segment-a-2', p_sequence_from => 2, p_sequence_to => 2,
                              p_hash => repeat('c', 64), p_predecessor => repeat('b', 64)),
           1, $1, $2, repeat('c', 64)) AS outcome`,
        [first, second],
      ),
    ).toBe("reserved");
    await submit(2, 2, second);

    // The teacher of the course reads both versions, each with its own text and round.
    expect(await readAs("vesna", 1)).toEqual({
      status: "ok",
      revision: 1,
      round: 1,
      current: false,
      body: first,
    });
    expect(await readAs("vesna", 2)).toEqual({
      status: "ok",
      revision: 2,
      round: 2,
      current: true,
      body: second,
    });
    // A revision that does not exist, another teacher, another institution, the
    // student of the work and an unknown work all read the same not_found.
    expect(await readAs("vesna", 3)).toEqual({ status: "not_found" });
    expect(await readAs("vesna", 0)).toEqual({ status: "not_found" });
    for (const actor of ["marko", "petra", "tomo", "ana", "lea"]) {
      expect(await readAs(actor, 1)).toEqual({ status: "not_found" });
    }
    expect(await route.get("vesna", "doc-nepostojeci", 1)).toEqual({ status: "not_found" });
    expect(await readAs("anon", 1)).toEqual({ status: "unauthenticated" });
    // Vesna's reads of the text are logged; the student's refused read is not hers to log.
    const logged = await db.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM audit.access_log WHERE document_id = 'doc-a' AND surface = 'replay'",
    );
    expect(Number(logged.rows[0]?.n)).toBeGreaterThanOrEqual(1);

    // Ana withdraws round 2: it is no version any more, round 1 still is.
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
       WHERE q.document_id = 'doc-a' AND q.attempt = 2;
      RESET ROLE;
    `);
    expect(await readAs("vesna", 2)).toEqual({ status: "not_found" });
    expect(await readAs("vesna", 1)).toMatchObject({ status: "ok", round: 1, current: false });
  } finally {
    await db.close();
  }
});

// GR-91: the bibliography belongs to the submitted document. The separate
// personal notebook is not a source of the teacher's copy of that revision.
it("locks a team's cited sources and keeps the original list after a permitted late resubmission", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(
      fixture("evidence-acceptance").replace(/^\\ir institution\.inc$/mu, () =>
        fixture("institution"),
      ),
    );
    const ask = (actor: string, sql: string) =>
      outcome(db, "SELECT pg_temp.ask($1, $2) AS outcome", [actor, sql]);
    await db.exec(`
      SET LOCAL ROLE ductus_identity;
      INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
        VALUES (pg_temp.id('z1'), 2, pg_temp.id('dora'), pg_temp.id('fak_a'));
      INSERT INTO institution.assignment_team_setting
        (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
        VALUES (pg_temp.id('fak_a'), pg_temp.id('z1'), true, 2, 3, 'student_choice', 'shared_document', pg_temp.id('vesna'));
      RESET ROLE;
    `);
    expect(await ask("ana", "SELECT 'ok' FROM app.team_action({z1}, 'create', NULL)")).toBe("ok");
    const team = await outcome(
      db,
      "SELECT team_id::text AS outcome FROM institution.work_team_members_now(pg_temp.id('z1'))",
    );
    expect(await ask("dora", `SELECT 'ok' FROM app.team_action({z1}, 'join', '${team}')`)).toBe(
      "ok",
    );
    expect(await ask("ana", "SELECT outcome FROM app.open_student_work({z1}, true)")).toBe(
      "opened",
    );

    const id = "10000000-0000-4000-8000-000000000001";
    const version = (title: string) =>
      canonicalizeJcs({
        schemaVersion: 4,
        nodes: [
          {
            type: "paragraph",
            id: "20000000-0000-4000-8000-000000000002",
            children: [
              { type: "text", text: "Izmišljena tvrdnja ", marks: [] },
              { type: "citation", sourceId: id },
            ],
          },
        ],
        sources: [
          {
            type: "book",
            id,
            title,
            authors: [{ kind: "organization", name: "Ogledni zavod" }],
            year: 2025,
            place: "Zagreb",
            publisher: "Ogledna naklada",
          },
        ],
      });
    const original = version("Ogledni naslov");
    const revised = version("Ispravljeni ogledni naslov");
    for (const body of [original, revised])
      expect((await verifyVersionedDocumentSnapshot(Buffer.from(body))).ok).toBe(true);
    const submitAndReadLateFlag = async (revision: number, body: string) => {
      const request = await ask(
        "dora",
        `SELECT submission_request_id::text FROM app.request_submission('doc-a', ${revision})`,
      );
      expect(
        await outcome(
          db,
          `SELECT pg_temp.ask('dora', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
             $1::text, pg_temp.sha($2))) AS outcome`,
          [request, body],
        ),
      ).toBe("recorded");
      // Other works can have the same revision. Only this request identifies our submission.
      return outcome(
        db,
        `SELECT after_deadline::text AS outcome FROM evidence.submission
          WHERE submission_request_id = $1::uuid AND revision = $2`,
        [request, revision],
      );
    };
    const reader = createTeacherSubmissionVersion(actingIn(db));
    const read = (revision: number) => reader.get("vesna", "doc-a", revision);
    const commit = (actor: string, n: number, before: string, after: string) =>
      outcome(
        db,
        `SELECT pg_temp.ask($1, format(
        'SELECT outcome FROM app.commit_evidence_segment(%L,%L,%s,%L,%L,%L::jsonb,%L,%L,%L,NULL::jsonb,NULL::jsonb)',
        'pkg-a', 'tx-' || $2::int, $2::int - 1, pg_temp.sha($3), pg_temp.sha($4),
        pg_temp.descriptor('pkg-a','doc-a','seg-' || $2::int, $2::int, $2::int, 1, repeat($2::text,64),
          CASE WHEN $2::int = 2 THEN repeat('1',64) END, 123, 'session-' || $1)::text,
        repeat($2::text,64),'synthetic://pkg-a/tx-' || $2::int,$4)) AS outcome`,
        [actor, n, before, after],
      );
    expect(await commit("ana", 1, "a".repeat(64), original)).toBe("reserved");
    expect(await submitAndReadLateFlag(1, original)).toBe("false");
    const edit = (actor: string) => commit(actor, 2, original, revised);
    expect(await read(1)).toMatchObject({ status: "ok", round: 1, current: true, body: original });

    // The existing assignment switch permits late submission for the whole team.
    await db.exec(`
      SET LOCAL ROLE ductus_identity;
      INSERT INTO institution.assignment_version
        (assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
         evidence_profile, import_allowed, created_by)
      SELECT v.assignment_id, 3, v.title, v.instructions, v.work_type, now() - interval '2 days',
             now() - interval '1 day', v.ai_policy, v.ai_purposes, v.evidence_profile, v.import_allowed, v.created_by
        FROM institution.assignment_version v WHERE assignment_id = pg_temp.id('z1') AND version_no = 2;
      UPDATE institution.assignment SET current_version = 3, late_submission_allowed = true WHERE id = pg_temp.id('z1');
      INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
        SELECT pg_temp.id('z1'), 3, pg_temp.id(s), pg_temp.id('fak_a') FROM unnest(ARRAY['ana','dora']) s;
      RESET ROLE;
    `);
    for (const who of ["ana", "dora"]) expect(await edit(who), who).toBe("not_accepting");
    expect(
      await ask(
        "vesna",
        "SELECT outcome FROM app.return_work_for_revision('doc-a','Provjerite naslov.',NULL)",
      ),
    ).toBe("returned");
    expect(await edit("dora")).toBe("reserved");
    expect(await read(1)).toMatchObject({ status: "ok", round: 1, current: false, body: original });
    expect(await read(2)).toEqual({ status: "not_found" });
    expect(await submitAndReadLateFlag(2, revised)).toBe("true");
    expect(await read(1)).toMatchObject({ status: "ok", round: 1, current: false, body: original });
    expect(await read(2)).toMatchObject({ status: "ok", round: 2, current: true, body: revised });
  } finally {
    await db.close();
  }
});
