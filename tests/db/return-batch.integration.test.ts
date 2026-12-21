import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

import pg from "pg";
import { expect, it } from "vitest";

import { createReturnsForRevision, type WithActor } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

const url = requireLoopbackDatabaseUrl(
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura",
  "The batch return test requires a local database.",
);
const fixtures = new URL("../../db/main/tests/fixtures/", import.meta.url);

// Use one savepoint per request inside the test transaction. The hook runs after
// a real statement completes, before the next statement sees its own snapshot.
function reader(
  db: pg.Client,
  afterQuery: (row: pg.QueryResultRow | undefined, documentId: string) => Promise<void>,
) {
  const withActor: WithActor = async (token, run) => {
    await db.query("SAVEPOINT batch_request");
    try {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.query("SET LOCAL ROLE ductus_app");
      const result = await run({
        async query<Row extends pg.QueryResultRow>(sql: string, values?: readonly unknown[]) {
          const { rows } = await db.query<Row>(sql, [...(values ?? [])]);
          await afterQuery(rows[0], String(values?.[0]));
          return { rows, rowCount: rows.length };
        },
      });
      await db.query("RESET ROLE; RELEASE SAVEPOINT batch_request");
      return result;
    } catch (error) {
      await db.query("ROLLBACK TO SAVEPOINT batch_request; RELEASE SAVEPOINT batch_request");
      throw error;
    }
  };
  return createReturnsForRevision(withActor);
}

async function seed(db: pg.Client) {
  // The race commits these rows in its own database. Omit the cluster-wide test role.
  await db.query(
    readFileSync(new URL("institution.inc", fixtures), "utf8").replace(
      "CREATE ROLE ductus_test_stranger NOLOGIN;",
      "",
    ),
  );

  await db.query(
    readFileSync(new URL("evidence-acceptance.inc", fixtures), "utf8").replace(
      /^\\ir institution\.inc\r?\n/mu,
      "",
    ),
  );
  await db.query(`
      SELECT pg_temp.call('ana','pkg-a','request-1',pg_temp.descriptor(),0,
                          repeat('a',64),repeat('d',64),repeat('b',64));
      SET CONSTRAINTS ALL DEFERRED;
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.project(id,institution_id,assignment_id,principal_id)
      VALUES ('project-d',pg_temp.id('fak_a'),pg_temp.id('z1'),pg_temp.id('dora'));
      INSERT INTO evidence.document(id,institution_id,project_id,principal_id,current_content_hash)
      VALUES ('doc-1',pg_temp.id('fak_a'),'project-d',pg_temp.id('dora'),pg_temp.h('d'));
      INSERT INTO evidence.document_revision(document_id,institution_id,revision,base_revision,principal_id,content_hash)
      VALUES ('doc-1',pg_temp.id('fak_a'),0,NULL,pg_temp.id('dora'),pg_temp.h('d')),
             ('doc-1',pg_temp.id('fak_a'),1,0,pg_temp.id('dora'),pg_temp.h('e'));
      INSERT INTO evidence.submission_request(institution_id,assignment_id,assignment_version,project_id,document_id,
                                              principal_id,revision,content_hash,requested_at)
      VALUES (pg_temp.id('fak_a'),pg_temp.id('z1'),2,'project-d','doc-1',pg_temp.id('dora'),1,pg_temp.h('e'),now());
      INSERT INTO evidence.submission(submission_request_id,institution_id,principal_id,assignment_id,assignment_version,
                                      revision,artifact_hash,requested_at,due_at,recorded_at)
      SELECT id,institution_id,principal_id,assignment_id,assignment_version,revision,content_hash,
             requested_at,now()+interval '30 days',now() FROM evidence.submission_request WHERE document_id='doc-1';
      SET CONSTRAINTS ALL IMMEDIATE;
      SET CONSTRAINTS evidence.evidence_document_current_revision_fkey DEFERRED;
      RESET ROLE;`);
  const {
    rows: [actor],
  } = await db.query<{ token: string; assignment: string }>(
    "SELECT token, pg_temp.id('z1') AS assignment FROM tok WHERE name='vesna'",
  );
  return actor!;
}

it("rolls back a fresh first return when the second work was resubmitted unchanged", async () => {
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  const completed: string[] = [];
  try {
    await db.query("BEGIN");
    const actor = await seed(db);
    const port = reader(db, async (row, documentId) => {
      if (row?.outcome === "returned") completed.push(documentId);
    });
    const documents = ["doc-a", "doc-1"];
    const submit = async () => {
      await db.query(`
        SELECT pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a',1) $$);
        SELECT pg_temp.ask('ana',format('SELECT outcome FROM app.record_submission(%L::uuid,%L)',q.id,q.content_hash))
          FROM evidence.submission_request q WHERE document_id='doc-a' ORDER BY attempt DESC LIMIT 1;`);
      const snapshot = await port.readSubmissions(actor.token, actor.assignment, documents);
      if (snapshot.status !== "ready") throw new Error(snapshot.status);
      expect(snapshot.items.map((item) => item.revision)).toEqual([1, 1]);
      return snapshot.items.map((item) => item.submissionId);
    };
    const first = await submit();
    await db.query(
      `SELECT pg_temp.ask('vesna',$$ SELECT outcome FROM app.return_work_for_revision('doc-a','First round',NULL) $$)`,
    );
    const second = await submit();
    expect(second[0]).not.toBe(first[0]);
    expect(second[1]).toBe(first[1]);
    const send = (ids: (string | null)[]) =>
      port.returnWorks(actor.token, actor.assignment, documents, "Second round", undefined, ids);
    const written = async () =>
      (
        await db.query(
          "SELECT submission_id FROM evidence.submission_return WHERE comment='Second round'",
        )
      ).rows;
    expect(await send(first)).toEqual({ status: "conflict" });
    expect(completed).toEqual(["doc-1"]);
    expect(await written()).toEqual([]);
    completed.length = 0;
    const fresh = await send(second);
    expect(completed).toEqual(["doc-1", "doc-a"]);
    expect(fresh.status).toBe("returned");
    if (fresh.status === "returned")
      expect(fresh.items.map((item) => item.documentId)).toEqual(documents);
    expect(await written()).toHaveLength(2);
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});

// Unlike the savepoint-only test, two sessions must see committed fixture changes.
// Migrate and discard a private loopback database, leaving the shared one untouched.
it("rejects two empty works that were never empty in the same snapshot", async () => {
  const name = `ductus_batch_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: url });
  const connectionString = new URL("/" + name, url).href;
  const writer = new pg.Client({ connectionString });
  const teacher = new pg.Client({ connectionString });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name} OWNER ductus_migrator`);
    await writer.connect();
    await teacher.connect();
    const migrations = new URL("../../db/main/migrations/", import.meta.url);
    await writer.query("SET SESSION AUTHORIZATION ductus_migrator");
    for (const file of readdirSync(migrations)
      .filter((f) => f.endsWith(".sql"))
      .sort()) {
      const sql = readFileSync(new URL(file, migrations), "utf8");
      const down = sql.indexOf("-- migrate:down");
      if (down < 0) throw new Error(file);
      await writer.query(`BEGIN;\n${sql.slice(0, down)}\nCOMMIT;`);
    }
    await writer.query("RESET SESSION AUTHORIZATION; BEGIN");
    const { token, assignment } = await seed(writer);
    await writer.query(`
      SELECT pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a',1) $$);
      SELECT pg_temp.ask('ana',format('SELECT outcome FROM app.record_submission(%L::uuid,%L)',q.id,q.content_hash))
        FROM evidence.submission_request q WHERE document_id='doc-a';
      INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
        VALUES (pg_temp.id('k1'), pg_temp.id('fak_a'), pg_temp.id('boris'), 'student');
      SET CONSTRAINTS ALL DEFERRED;
      SET LOCAL ROLE ductus_evidence;
      INSERT INTO evidence.project(id,institution_id,assignment_id,principal_id)
        VALUES ('project-boris',pg_temp.id('fak_a'),pg_temp.id('z1'),pg_temp.id('boris'));
      INSERT INTO evidence.document(id,institution_id,project_id,principal_id,current_content_hash)
        VALUES ('doc-0',pg_temp.id('fak_a'),'project-boris',pg_temp.id('boris'),pg_temp.h('d'));
      INSERT INTO evidence.document_revision(document_id,institution_id,revision,base_revision,principal_id,content_hash)
        VALUES ('doc-0',pg_temp.id('fak_a'),0,NULL,pg_temp.id('boris'),pg_temp.h('d')),
               ('doc-0',pg_temp.id('fak_a'),1,0,pg_temp.id('boris'),pg_temp.h('e'));
      INSERT INTO evidence.signing_key
        (key_id,key_version,evidence_domain_id,institution_id,purpose,algorithm,key_base64url,valid_from)
        VALUES ('key-a','1','00000000-0000-4000-8000-0000000000d1',pg_temp.id('fak_a'),'receipt','Ed25519',
        'MCowBQYDK2VwAyEA' || rtrim(encode(decode(repeat('11',32),'hex'),'base64'),'='),date_trunc('minute',now())-interval '1 day');
      COMMIT;`);
    await teacher.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    const documents = ["doc-0", "doc-1", "doc-a"];
    const observed: string[] = [];
    const port = reader(teacher, async (row, id) => {
      if (row?.state !== "nije_predano") return;
      observed.push(id);
      if (id !== documents[0]) return;
      // Commit A's submission and B's withdrawal together after reading A, before B.
      await writer.query(`
        BEGIN;
        SET LOCAL ROLE ductus_evidence;
        INSERT INTO evidence.submission_request(institution_id,assignment_id,assignment_version,project_id,document_id,
                                                principal_id,revision,content_hash,requested_at)
          VALUES (pg_temp.id('fak_a'),pg_temp.id('z1'),2,'project-boris','doc-0',pg_temp.id('boris'),1,pg_temp.h('e'),now());
        INSERT INTO evidence.submission(submission_request_id,institution_id,principal_id,assignment_id,assignment_version,
                                        revision,artifact_hash,requested_at,due_at,recorded_at)
          SELECT id,institution_id,principal_id,assignment_id,assignment_version,revision,content_hash,
                 requested_at,(SELECT due_at FROM evidence.submission WHERE principal_id=pg_temp.id('dora')),now() FROM evidence.submission_request WHERE document_id='doc-0';
        INSERT INTO evidence.submission_withdrawal(id,submission_id,institution_id,principal_id,assignment_id,
          withdrawn_at,due_at,key_id,key_version,signed_at,receipt_payload,payload_digest_sha256)
          SELECT gen_random_uuid(),id,institution_id,principal_id,assignment_id,
            now(),due_at,'key-a','1',now(),'synthetic',pg_temp.sha('synthetic')
            FROM evidence.submission WHERE principal_id=pg_temp.id('dora');
        COMMIT;`);
    });
    const read = async () => {
      const snapshot = await port.readSubmissions(token, assignment, documents);
      if (snapshot.status !== "ready") throw new Error(snapshot.status);
      return snapshot.items.map((item) => item.submissionId);
    };
    const before = await read();
    expect(before).toEqual([null, expect.any(String), expect.any(String)]);
    const result = await port.returnWorks(token, assignment, documents, "Race", undefined, [
      null,
      null,
      before[2]!,
    ]);
    expect(observed).toEqual(documents.slice(0, 2));
    expect(result).toEqual({ status: "conflict" });
    expect(await read()).toEqual([expect.any(String), null, before[2]]);
    expect((await teacher.query("SELECT id FROM evidence.submission_return")).rows).toEqual([]);
  } finally {
    await teacher.end();
    await writer.end();
    await admin.query(`DROP DATABASE IF EXISTS ${name}`);
    await admin.end();
  }
}, 120_000);
