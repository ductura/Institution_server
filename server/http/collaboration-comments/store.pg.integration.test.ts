import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { TestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";

import { execute } from "./store.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const NODE = "0f1e2d3c-4b5a-4968-8776-655443322110";
const SNAPSHOT = `{"nodes":[{"children":[{"marks":[],"text":"Sintetički tekst","type":"text"}],"id":"${NODE}","type":"paragraph"}],"schemaVersion":1}`;
const WORK = { documentId: "doc-a" };
const STUDENT = "D".repeat(43);
const TEACHER = "A".repeat(43);
const OTHER_STUDENT = "E".repeat(43);
const OTHER_TENANT = "I".repeat(43);

/**
 * institution.inc, mentorship.inc when asked, evidence-acceptance.inc, and a
 * WithActor as ductus_app.
 */
async function open(db: TestDatabase, mentorship = false): Promise<WithActor> {
  await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
  if (mentorship) await db.exec(readFileSync(new URL("mentorship.inc", FIXTURES), "utf8"));
  await db.exec(
    readFileSync(new URL("evidence-acceptance.inc", FIXTURES), "utf8").replace(
      /^\\ir institution\.inc\r?\n/mu,
      "",
    ),
  );
  return async (token, run) => {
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
}

/** One pg_temp step of the fixtures; its text answer. */
async function step(db: TestDatabase, sql: string): Promise<unknown> {
  const { rows } = await db.query<{ answer: unknown }>(`SELECT (${sql}) AS answer`);
  return rows[0]?.answer;
}

async function saveCheckpoint(db: TestDatabase) {
  const saved = await db.query<{ outcome: string }>(
    `SELECT pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(),
                         0, repeat('a',64), $1, repeat('b',64)) AS outcome`,
    [SNAPSHOT],
  );
  expect(saved.rows[0]?.outcome).toBe("reserved");
  const checkpoint = await db.query<{ outcome: string }>(
    `SELECT pg_temp.ask_as('ductus_worker', 'anon', format(
       'SELECT app.worker_record_reconstruction_checkpoint(%L::uuid, %L, 1, %L, %L)',
       '00000000-0000-4000-8000-0000000000d1', 'pkg-a', repeat('b',64), $1::text)) AS outcome`,
    [SNAPSHOT],
  );
  expect(checkpoint.rows[0]?.outcome).toBe("recorded");
}

async function submitCheckpoint(db: TestDatabase) {
  expect(
    await step(
      db,
      `pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$)`,
    ),
  ).toBe("requested");
  const recorded = await db.query<{ outcome: string }>(
    `SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
               id, content_hash)) AS outcome
       FROM evidence.submission_request WHERE document_id = 'doc-a' AND revision = 1`,
  );
  expect(recorded.rows[0]?.outcome).toBe("recorded");
}

it("stores shared comments under ductus_app without changing the work or its revision", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    const withActor = await open(db);
    const published = await withActor(STUDENT, (tx) =>
      tx.query("SELECT * FROM collaboration.publish_live_state($1, NULL, $2)", [
        WORK.documentId,
        SNAPSHOT,
      ]),
    );
    expect(published.rows).toMatchObject([{ outcome: "accepted" }]);
    const evidence = () =>
      db.query(
        `SELECT row_to_json(d) AS document, row_to_json(r) AS revision
           FROM evidence.document d JOIN evidence.document_revision r ON r.document_id = d.id
          WHERE d.id = $1 ORDER BY r.revision`,
        [WORK.documentId],
      );
    await saveCheckpoint(db);
    const anchor = {
      nodeId: NODE,
      quote: "tekst",
      startHint: 11,
      endHint: 16,
      prefix: " ",
      suffix: "",
    };
    // null leaves the revision out of the body.
    const create = (value: typeof anchor | null, revision: number | null = 1) =>
      withActor(TEACHER, (tx) =>
        execute(tx, "create", {
          ...WORK,
          body: "Dopuni izvor.",
          anchor: value,
          ...(revision === null ? {} : { revision }),
        }),
      );
    expect(await create(anchor)).toEqual({ status: 409 });
    await expect(create(null)).rejects.toMatchObject({ code: "ZD422" });
    await submitCheckpoint(db);
    const before = (await evidence()).rows;
    expect(await create({ ...anchor, quote: "nacrt" })).toEqual({ status: 409 });
    expect((await create(anchor)).status).toBe(200);
    expect((await create(null)).status).toBe(200);
    // A teacher must name a revision that exists (INT-15-SRV).
    for (const revision of [null, 2]) {
      await expect(create(null, revision)).rejects.toMatchObject({ code: "ZD422" });
    }

    const list = (token: string) => withActor(token, (tx) => execute(tx, "list", WORK));
    for (const token of [TEACHER, STUDENT]) {
      const comment = { body: "Dopuni izvor.", authorRole: "teacher", isOwn: token === TEACHER };
      const result = await list(token);
      expect(result).toMatchObject({
        status: 200,
        body: {
          comments: expect.arrayContaining([
            expect.objectContaining({
              ...comment,
              anchor,
              revision: 1,
              round: 1,
              mandatory: false,
            }),
            expect.objectContaining({
              ...comment,
              anchor: null,
              revision: 1,
              round: 1,
              mandatory: false,
            }),
          ]),
        },
      });
    }
    await expect(list(OTHER_STUDENT)).rejects.toMatchObject({ code: "ZD403" });
    await expect(list(OTHER_TENANT)).rejects.toMatchObject({ code: "ZD403" });
    expect((await evidence()).rows).toEqual(before);
    const live = await withActor(STUDENT, (tx) =>
      tx.query("SELECT body FROM collaboration.read_live_state($1, NULL)", [WORK.documentId]),
    );
    expect(live.rows).toEqual([{ body: SNAPSHOT }]);
  } finally {
    await db.close();
  }
});

// ED-KOM-OBAVEZNO-KRUG (D43, D53, D62) on the real RPCs: Ana hands in revision
// 1, withdraws it and hands in revision 2, as 205-submission-withdrawal.sql
// does. The thread on revision 2 is in round 2: revision 1 counts once, though
// it has a submission and a withdrawal row; a must comment is mandatory. Once
// for Vesna's course (doc-a of z1, read through app.student_workspace) and once
// for Marko's mentorship ms1 (zm1, read through app.student_mentored_workspace),
// as 038-mentorship-evidence-path.sql opens and commits it.
const MARKO = "B".repeat(43);
it.each([
  {
    work: "a course",
    teacher: TEACHER,
    assignment: "{z1}",
    reader:
      "pg_temp.ask('vesna', $q$ SELECT string_agg(kind || ':' || revision, ' ') FROM app.teacher_submission_history({z1}, {ana}) $q$)",
    initial: "repeat('a', 64)",
  },
  {
    work: "a mentorship",
    teacher: MARKO,
    assignment: "{zm1}",
    reader:
      "pg_temp.ask('marko', $q$ SELECT string_agg(kind || ':' || revision, ' ') FROM app.teacher_submission_history({zm1}, {ana}) $q$)",
    initial: "evidence.revision_zero_document_v4()",
  },
])(
  "derives the round from the real submission history and mandatory from the kind for $work",
  async ({ work, teacher, assignment, reader, initial }) => {
    const db = await createTestDatabase("main", { authority: true });
    try {
      const mentored = work === "a mentorship";
      const withActor = await open(db, mentored);
      await db.exec(`
        SET LOCAL ROLE ductus_evidence;
        INSERT INTO evidence.signing_key
          (key_id, key_version, evidence_domain_id, institution_id, purpose, algorithm, key_base64url, valid_from)
        VALUES ('key-a', '1', '00000000-0000-4000-8000-0000000000d1', pg_temp.id('fak_a'), 'receipt', 'Ed25519',
          'MCowBQYDK2VwAyEA' || translate(rtrim(encode(decode(repeat('11', 32), 'hex'), 'base64'), '='), '+/', '-_'),
          date_trunc('minute', now()) - interval '1 day');
        RESET ROLE;`);
      const ana = (sql: string) => step(db, `pg_temp.ask('ana', ${literal(sql)})`);
      const id = async (sql: string) => String(await step(db, sql));
      if (mentored) {
        expect(await ana("SELECT outcome FROM app.open_student_work({zm1}::uuid)")).toBe("opened");
      }
      const documentId = await id(
        `SELECT d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
          WHERE p.principal_id = pg_temp.id('ana') AND p.assignment_id = pg_temp.id('${assignment.slice(1, -1)}')`,
      );
      const pkg = await id(
        `SELECT id FROM evidence.package WHERE document_id = ${literal(documentId)}`,
      );
      const commit = (
        request: string,
        revision: number,
        from: string,
        to: string,
        hash: string,
        previous: string | null,
      ) =>
        step(
          db,
          `pg_temp.call('ana', ${literal(pkg)}, '${request}', pg_temp.descriptor(p_package => ${literal(pkg)},` +
            ` p_document => ${literal(documentId)}, p_segment => 'segment-${request}',` +
            ` p_sequence_from => ${revision + 1}, p_sequence_to => ${revision + 1}, p_hash => repeat('${hash}', 64),` +
            ` p_predecessor => ${previous === null ? "NULL" : `repeat('${previous}', 64)`}),` +
            ` ${revision}, ${from}, ${to}, repeat('${hash}', 64))`,
        );
      const handIn = async (revision: number, letter: string) => {
        expect(
          await ana(
            `SELECT concat_ws(' ', outcome, revision) FROM app.request_submission(${literal(documentId)}, ${revision})`,
          ),
        ).toBe(`requested ${revision}`);
        const request = await id(
          `SELECT id::text FROM evidence.submission_request WHERE document_id = ${literal(documentId)} AND attempt = ${revision}`,
        );
        expect(
          await ana(
            `SELECT outcome FROM app.record_submission('${request}'::uuid, pg_temp.h('${letter}'))`,
          ),
        ).toBe("recorded");
      };
      const signature = JSON.stringify({
        algorithm: "Ed25519",
        keyId: "key-a",
        keyVersion: "1",
        signatureEncoding: "raw",
        signatureBase64Url: `${"A".repeat(85)}A`,
      });

      const body = { documentId };
      const create = (revision: number) =>
        withActor(teacher, (tx) =>
          execute(tx, "create", { ...body, body: `Krug ${revision}.`, anchor: null, revision }),
        );

      expect(await commit("r1", 0, initial, "repeat('d', 64)", "b", null)).toBe("reserved");
      await expect(create(1)).rejects.toMatchObject({ code: "ZD422" });
      await handIn(1, "d");
      expect((await create(1)).status).toBe(200);
      const submission1 = await id(
        `SELECT s.id::text FROM evidence.submission s WHERE s.assignment_id = pg_temp.id('${assignment.slice(1, -1)}')`,
      );
      const issuance = String(
        await ana(
          `SELECT issuance_id::text FROM app.prepare_submission_receipt('${submission1}'::uuid, 'key-a', '1')`,
        ),
      );
      const digest = await id(
        `SELECT payload_digest_sha256 FROM evidence.submission_receipt_issuance WHERE id = '${issuance}'::uuid`,
      );
      expect(
        await ana(
          `SELECT outcome FROM app.attach_submission_receipt('${issuance}'::uuid, '${digest}', '${signature}'::jsonb)`,
        ),
      ).toBe("attached");
      expect(
        await ana(`SELECT outcome FROM app.withdraw_submission(${assignment}::uuid, 'key-a', '1')`),
      ).toBe("withdrawn");
      const withdrawal = await id("SELECT id::text FROM evidence.submission_withdrawal");
      const withdrawalDigest = await id(
        "SELECT payload_digest_sha256 FROM evidence.submission_withdrawal",
      );
      expect(
        await ana(
          `SELECT outcome FROM app.attach_withdrawal_receipt('${withdrawal}'::uuid, '${withdrawalDigest}', '${signature}'::jsonb)`,
        ),
      ).toBe("attached");
      expect(await commit("r2", 1, "repeat('d', 64)", "repeat('e', 64)", "c", "b")).toBe(
        "reserved",
      );
      await handIn(2, "e");
      // The history the teacher reads: revision 1 twice (handed in, withdrawn), revision 2 once.
      expect(await step(db, reader)).toBe("submission:1 withdrawal:1 submission:2");

      await expect(create(1)).rejects.toMatchObject({ code: "ZD422" });
      expect((await create(2)).status).toBe(200);
      // The kind a published draft of kind must carries (20261220300000_comment_kind.sql).
      await db.query("UPDATE collaboration.comment SET kind = 'must' WHERE body = 'Krug 2.'");

      for (const token of [teacher, STUDENT]) {
        const result = await withActor(token, (tx) => execute(tx, "list", body));
        if (result.status !== 200) throw new Error(`list answered ${result.status}`);
        const comments = (result.body as { comments: Record<string, unknown>[] }).comments;
        expect(
          comments
            .map(({ body, kind, revision, round, mandatory }) => ({
              body,
              kind,
              revision,
              round,
              mandatory,
            }))
            .sort((a, b) => Number(a.revision) - Number(b.revision)),
        ).toEqual([
          { body: "Krug 1.", kind: null, revision: 1, round: 1, mandatory: false },
          { body: "Krug 2.", kind: "must", revision: 2, round: 2, mandatory: true },
        ]);
      }
      for (const token of [OTHER_STUDENT, OTHER_TENANT, mentored ? TEACHER : MARKO]) {
        await expect(withActor(token, (tx) => execute(tx, "list", body))).rejects.toMatchObject({
          code: "ZD403",
        });
      }
    } finally {
      await db.close();
    }
  },
);

/** A SQL string literal. */
function literal(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

it("requires the submitted checkpoint for a shown comment and rejects mismatches", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    const withActor = await open(db);
    const hash = createHash("sha256").update(SNAPSHOT).digest("hex");
    await saveCheckpoint(db);
    const publish = (previous: unknown, body: string) =>
      withActor(STUDENT, (tx) =>
        tx.query("SELECT * FROM collaboration.publish_live_state($1, $2, $3)", [
          WORK.documentId,
          previous,
          body,
        ]),
      );
    const live = await publish(null, SNAPSHOT);
    const create = (revision: number, submitted: boolean, shownHash = hash) =>
      withActor(TEACHER, (tx) =>
        execute(
          tx,
          "create",
          { ...WORK, body: "Dopuni izvor.", anchor: null, revision, kind: "must" },
          { hash: shownHash, submitted },
        ),
      );
    await expect(create(1, false)).rejects.toMatchObject({ code: "ZD409" });
    await expect(create(2, false)).rejects.toMatchObject({ code: "ZD409" });
    await expect(create(1, true)).rejects.toMatchObject({ code: "ZD409" });
    const draft = SNAPSHOT.replace("tekst", "rad");
    expect((await publish(live.rows[0]?.write_token, draft)).rows).toMatchObject([
      { outcome: "accepted" },
    ]);
    await submitCheckpoint(db);
    await expect(create(1, false)).rejects.toMatchObject({ code: "ZD409" });
    await expect(create(2, true)).rejects.toMatchObject({ code: "ZD409" });
    const draftHash = createHash("sha256").update(draft).digest("hex");
    await expect(create(1, true, draftHash)).rejects.toMatchObject({ code: "ZD409" });
    expect((await create(1, true)).status).toBe(200);
    expect(
      (
        await db.query(
          "SELECT revision::int FROM collaboration.comment_thread WHERE document_id = 'doc-a'",
        )
      ).rows,
    ).toEqual([{ revision: 1 }]);
  } finally {
    await db.close();
  }
});
