import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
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
