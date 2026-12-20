import { readFileSync } from "node:fs";

import pg from "pg";
import { expect, it } from "vitest";

import { createReturnsForRevision, type WithActor } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// Every row is synthetic and disappears with the outer transaction. One savepoint per
// request lets a stale second RPC undo the first RPC, as a transaction per request does.
const url = requireLoopbackDatabaseUrl(
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura",
  "The batch return test requires a local database.",
);
const fixtures = new URL("../../db/main/tests/fixtures/", import.meta.url);

it("rolls back a fresh first return when the second work was resubmitted unchanged", async () => {
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  const completed: string[] = [];
  const withActor: WithActor = async (token, run) => {
    await db.query("SAVEPOINT batch_request");
    try {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.query("SET LOCAL ROLE ductus_app");
      const result = await run({
        async query<Row extends pg.QueryResultRow>(sql: string, values?: readonly unknown[]) {
          const { rows } = await db.query<Row>(sql, [...(values ?? [])]);
          if (rows[0]?.outcome === "returned") completed.push(String(values?.[0]));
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
  try {
    await db.query("BEGIN");
    await db.query(readFileSync(new URL("institution.inc", fixtures), "utf8"));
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
      VALUES ('doc-0',pg_temp.id('fak_a'),'project-d',pg_temp.id('dora'),pg_temp.h('d'));
      INSERT INTO evidence.document_revision(document_id,institution_id,revision,base_revision,principal_id,content_hash)
      VALUES ('doc-0',pg_temp.id('fak_a'),0,NULL,pg_temp.id('dora'),pg_temp.h('d')),
             ('doc-0',pg_temp.id('fak_a'),1,0,pg_temp.id('dora'),pg_temp.h('e'));
      INSERT INTO evidence.submission_request(institution_id,assignment_id,assignment_version,project_id,document_id,
                                              principal_id,revision,content_hash,requested_at)
      VALUES (pg_temp.id('fak_a'),pg_temp.id('z1'),2,'project-d','doc-0',pg_temp.id('dora'),1,pg_temp.h('e'),now());
      INSERT INTO evidence.submission(submission_request_id,institution_id,principal_id,assignment_id,assignment_version,
                                      revision,artifact_hash,requested_at,due_at,recorded_at)
      SELECT id,institution_id,principal_id,assignment_id,assignment_version,revision,content_hash,
             requested_at,now()+interval '30 days',now() FROM evidence.submission_request WHERE document_id='doc-0';
      SET CONSTRAINTS ALL IMMEDIATE;
      SET CONSTRAINTS evidence.evidence_document_current_revision_fkey DEFERRED;
      RESET ROLE;`);
    const {
      rows: [actor],
    } = await db.query<{ token: string; assignment: string }>(
      "SELECT token, pg_temp.id('z1') AS assignment FROM tok WHERE name='vesna'",
    );
    const port = createReturnsForRevision(withActor);
    const documents = ["doc-a", "doc-0"];
    const submit = async () => {
      await db.query(`
        SELECT pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a',1) $$);
        SELECT pg_temp.ask('ana',format('SELECT outcome FROM app.record_submission(%L::uuid,%L)',q.id,q.content_hash))
          FROM evidence.submission_request q WHERE document_id='doc-a' ORDER BY attempt DESC LIMIT 1;`);
      const snapshot = await port.readSubmissions(actor!.token, actor!.assignment, documents);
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
      port.returnWorks(actor!.token, actor!.assignment, documents, "Second round", undefined, ids);
    const written = async () =>
      (
        await db.query(
          "SELECT submission_id FROM evidence.submission_return WHERE comment='Second round'",
        )
      ).rows;
    expect(await send(first)).toEqual({ status: "conflict" });
    expect(completed).toEqual(["doc-0"]);
    expect(await written()).toEqual([]);
    completed.length = 0;
    const fresh = await send(second);
    expect(completed).toEqual(["doc-0", "doc-a"]);
    expect(fresh.status).toBe("returned");
    if (fresh.status === "returned")
      expect(fresh.items.map((item) => item.documentId)).toEqual(documents);
    expect(await written()).toHaveLength(2);
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});
