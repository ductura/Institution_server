import { createHash, randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor, type ActorTransaction } from "../../server/database/index.ts";
import { createWorkConclusions } from "../../server/database/work-conclusion/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// ED-PREDANO-STUDENT-OSVRT-SRV: the withdrawal of a closing review against a publication at the same
// moment. pgTAP (db/main/tests/449) runs in one transaction and cannot race two calls, so here two
// real connections do. Whatever the order, the chain of a work never forks, the student never reads
// a review that is withdrawn, a teacher never withdraws a version they were not shown, and each row
// of the chain tells the student once. Every person, course, text and hash is invented; random ids
// of one random institution, removed afterwards. Loopback only.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The withdrawal race test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const applicationName = `it_withdrawal_${suffix}`;
const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 2 });
const app = new pg.Pool({
  connectionString: process.env.APP_DATABASE_URL,
  max: 4,
  application_name: applicationName,
});
const withActor = createWithActor(app);
const conclusions = createWorkConclusions(withActor);

const institutionId = randomUUID();
const courseId = randomUUID();
const assignmentId = randomUUID();
const names = ["vesna", "marko", "ana", "dora", "iva", "luka", "petra", "nika"] as const;
const teachers = ["vesna", "marko"] as const;
type Name = (typeof names)[number];
const people = Object.fromEntries(
  names.map((name) => [name, { id: randomUUID(), token: randomBytes(32).toString("base64url") }]),
) as Record<Name, { id: string; token: string }>;
// One work, handed in, for each order.
const documents = {
  ana: `doc-ana-${suffix}`,
  dora: `doc-dora-${suffix}`,
  iva: `doc-iva-${suffix}`,
  luka: `doc-luka-${suffix}`,
  petra: `doc-petra-${suffix}`,
  nika: `doc-nika-${suffix}`,
} as const;
type Student = keyof typeof documents;
const TEXT = `{"nodes":[{"children":[{"text":"Izmisljeni tekst ${suffix}.","type":"text"}],"id":"00000000-0000-4000-8000-000000000001","type":"paragraph"}],"schemaVersion":1}`;
const HASH = createHash("sha256").update(TEXT, "utf8").digest("hex");

const submit = (document: string) => async (tx: ActorTransaction) => {
  const requested = (
    await tx.query<{ outcome: string; requestId: string }>(
      'SELECT outcome, submission_request_id AS "requestId" FROM app.request_submission($1, 1)',
      [document],
    )
  ).rows[0]!;
  const recorded = (
    await tx.query<{ outcome: string }>("SELECT outcome FROM app.record_submission($1, $2)", [
      requested.requestId,
      HASH,
    ])
  ).rows[0]!;
  return [requested.outcome, recorded.outcome];
};
type Teacher = (typeof teachers)[number];
/** The first review of a handed-in work, published by Vesna: the package the teachers are shown. */
async function published(student: Student) {
  const document = documents[student];
  expect(await withActor(people[student].token, submit(document))).toEqual([
    "requested",
    "recorded",
  ]);
  const saved = await conclusions.saveDraftAt(people.vesna.token, document, "Prvi osvrt.", null);
  if (saved.status !== "ok") throw new Error(saved.status);
  const rev = saved.state.draft!.rev;
  const made = await conclusions.publishPackage(people.vesna.token, document, rev);
  if (made.status !== "ok") throw new Error(made.status);
  return { document, rev, shown: made.publication.package.id };
}
const draftOf = async (teacher: Teacher, document: string, text: string, rev: number | null) => {
  const saved = await conclusions.saveDraftAt(people[teacher].token, document, text, rev);
  if (saved.status !== "ok") throw new Error(saved.status);
  return saved.state.draft!.rev;
};
const withdrawCall = (document: string, id: string) => async (tx: ActorTransaction) =>
  (
    await tx.query<{ packageId: string | null }>(
      'SELECT package_id AS "packageId" FROM collaboration.withdraw_work_conclusion($1, $2::uuid)',
      [document, id],
    )
  ).rows.map((row) => row.packageId);
const publishCall = (document: string, rev: number) => async (tx: ActorTransaction) =>
  (
    await tx.query<{ madeVersion: number }>(
      'SELECT made_version AS "madeVersion" FROM collaboration.publish_work_conclusion_package($1, $2)',
      [document, rev],
    )
  ).rows.map((row) => row.madeVersion);
/** A first draft and its publication in one transaction: nobody else can lock that draft. */
const saveAndPublish = (document: string, text: string) => async (tx: ActorTransaction) => {
  const { rows } = await tx.query<{ rev: string }>(
    "SELECT draft_rev::text AS rev FROM collaboration.save_work_conclusion_draft_rev($1, $2, NULL)",
    [document, text],
  );
  return publishCall(document, Number(rows[0]!.rev))(tx);
};
/** What the student reads, the shape of the chain and the notices of it, oldest first. */
const after = async (student: Student) => {
  const { rows } = await admin.query<{ line: string }>(
    `WITH RECURSIVE chain AS (
       SELECT id, withdrawn, 1 AS n FROM collaboration.work_conclusion_publication
        WHERE document_id = $1 AND replaces_id IS NULL
       UNION ALL
       SELECT p.id, p.withdrawn, c.n + 1 FROM collaboration.work_conclusion_publication p
         JOIN chain c ON p.replaces_id = c.id)
     SELECT CASE WHEN c.withdrawn THEN 'withdrawn' ELSE 'published' END || ' '
            || (SELECT count(*) FROM institution.notification n WHERE n.recipient_id = $2
                   AND n.event_key = 'work_conclusion_' || CASE WHEN c.withdrawn THEN 'withdrawn' ELSE 'published' END || ':' || c.id) AS line
       FROM chain c ORDER BY c.n`,
    [documents[student], people[student].id],
  );
  const read = await conclusions.forStudent(people[student].token, documents[student]);
  return {
    chain: rows.map(({ line }) => line),
    read: read.status === "ok" ? (read.published?.text ?? null) : read.status,
  };
};

/** Waits until a call matching `pattern` is in PostgreSQL and blocked by another transaction. */
async function waitForBlocked(pattern: string, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await admin.query<{ blocked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_stat_activity a
          WHERE a.application_name = $1 AND a.state = 'active' AND a.query ILIKE $2
            AND a.wait_event_type = 'Lock' AND cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0
       ) AS blocked`,
      [applicationName, `%${pattern}%`],
    );
    if (result.rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`The call ${pattern} did not reach PostgreSQL and wait on another transaction.`);
}

/** Runs `first` and keeps its transaction open until `release` is called. */
function hold<T>(token: string, first: (tx: ActorTransaction) => Promise<T>) {
  let started!: (value: T) => void;
  let failed!: (error: unknown) => void;
  let release!: () => void;
  const answered = new Promise<T>((resolve, reject) => {
    started = resolve;
    failed = reject;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const done = withActor(token, async (tx) => {
    const value = await first(tx);
    started(value);
    await held;
    return value;
  });
  void done.catch(failed);
  return { answered, release, done };
}

const settle = <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ value, code: null as string | null }),
    (error: { code?: string }) => ({ value: null, code: error.code ?? "no code" }),
  );

beforeAll(async () => {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET CONSTRAINTS ALL DEFERRED");
    await client.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      institutionId,
      `it-withdrawal-${suffix}`,
    ]);
    for (const name of names) {
      const { id, token } = people[name];
      await client.query(
        `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          id,
          institutionId,
          `https://issuer-${suffix}.test`,
          `sub-${name}`,
          `${name}@${suffix}.example`,
        ],
      );
      await client.query(
        `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
         VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
        [token, id, institutionId],
      );
    }
    for (const teacher of teachers)
      await client.query(
        "INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at) VALUES ($1, $2, 'teacher', now())",
        [institutionId, people[teacher].id],
      );
    await client.query(
      `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
       VALUES ($1, $2, $3, '2026/2027', 'partially_allowed', $4)`,
      [courseId, institutionId, `Izmisljeni kolegij ${suffix}`, people.vesna.id],
    );
    for (const name of names)
      await client.query(
        "INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES ($1, $2, $3, $4)",
        [
          courseId,
          institutionId,
          people[name].id,
          (teachers as readonly string[]).includes(name) ? "teacher" : "student",
        ],
      );
    await client.query(
      "INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by) VALUES ($1, $2, $3, 1, $4)",
      [assignmentId, courseId, institutionId, people.vesna.id],
    );
    await client.query(
      `INSERT INTO institution.assignment_version
         (assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
          ai_purposes, evidence_profile, import_allowed, created_by)
       VALUES ($1, 1, 'Izmisljeni zadatak', 'Sinteticki zadatak.', 'essay', now() - interval '1 day', now() + interval '1 day',
               'partially_allowed', ARRAY[]::text[], 'extended', false, $2)`,
      [assignmentId, people.vesna.id],
    );
    for (const [student, document] of Object.entries(documents) as [Name, string][]) {
      const { id } = people[student];
      await client.query(
        "INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id) VALUES ($1, 1, $2, $3)",
        [assignmentId, id, institutionId],
      );
      await client.query(
        "INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES ($1, $2, $3, $4)",
        [`project-${document}`, institutionId, assignmentId, id],
      );
      await client.query(
        `INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision, current_content_hash)
         VALUES ($1, $2, $3, $4, 1, $5)`,
        [document, institutionId, `project-${document}`, id, HASH],
      );
      await client.query(
        `INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
         VALUES ($1, $2, 0, NULL, $3, $4), ($1, $2, 1, 0, $3, $5)`,
        [document, institutionId, id, "a".repeat(64), HASH],
      );
      await client.query(
        "INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body) VALUES ($1, $2, 1, $3)",
        [document, institutionId, TEXT],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

afterAll(async () => {
  try {
    await app.end();
  } finally {
    await cleanUp();
  }
});

async function cleanUp() {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    // Disposable synthetic rows only; the append-only triggers stay active in normal operation.
    await client.query("SET LOCAL session_replication_role = replica");
    const tables = await client.query<{ name: string }>(
      `SELECT format('%I.%I', c.table_schema, c.table_name) AS name
         FROM information_schema.columns c
         JOIN information_schema.tables t USING (table_schema, table_name)
        WHERE c.column_name = 'institution_id' AND c.data_type = 'uuid' AND t.table_type = 'BASE TABLE'
          AND c.table_schema IN ('institution', 'identity', 'evidence', 'audit', 'collaboration')`,
    );
    for (const { name } of tables.rows)
      await client.query(`DELETE FROM ${name} WHERE institution_id = $1`, [institutionId]);
    await client.query("DELETE FROM identity.institution WHERE id = $1", [institutionId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    await admin.end();
  }
}

/** Runs `first`, starts `second` while the transaction of `first` is open, and answers both. */
async function inOrder<A, B>(
  first: readonly [Teacher, (tx: ActorTransaction) => Promise<A>],
  second: readonly [Teacher, (tx: ActorTransaction) => Promise<B>],
  waits: string,
) {
  const held = hold(people[first[0]].token, first[1]);
  let other: ReturnType<typeof settle<B>>;
  try {
    await held.answered;
    other = settle(withActor(people[second[0]].token, second[1]));
    await waitForBlocked(waits);
  } finally {
    held.release();
  }
  return { first: await held.done, second: await other };
}

describe("a withdrawal against another act, over two real connections", () => {
  it("correction first: the withdrawal waits, then conflicts and the correction stays", async () => {
    const { document, rev, shown } = await published("ana");
    const next = await draftOf("vesna", document, "Ispravak.", rev);
    const answer = await inOrder(
      ["vesna", publishCall(document, next)],
      ["marko", withdrawCall(document, shown)],
      "withdraw_work_conclusion",
    );
    expect(answer).toEqual({ first: [2], second: { value: null, code: "ZD409" } });
    expect(await after("ana")).toEqual({
      chain: ["published 1", "published 1"],
      read: "Ispravak.",
    });
  });

  it("withdrawal first: a repeat of the publication waits, then conflicts and brings nothing back", async () => {
    const { document, rev, shown } = await published("dora");
    const answer = await inOrder(
      ["marko", withdrawCall(document, shown)],
      ["vesna", publishCall(document, rev)],
      "publish_work_conclusion_package",
    );
    expect(answer).toEqual({ first: [null], second: { value: null, code: "ZD409" } });
    expect(await after("dora")).toEqual({ chain: ["published 1", "withdrawn 1"], read: null });
  });

  it("withdrawal first: another teacher's new publication waits and continues the chain", async () => {
    const { document, shown } = await published("iva");
    const rev = await draftOf("marko", document, "Prvi osvrt.", null);
    const answer = await inOrder(
      ["vesna", withdrawCall(document, shown)],
      ["marko", publishCall(document, rev)],
      "publish_work_conclusion_package",
    );
    expect(answer).toEqual({ first: [null], second: { value: [2], code: null } });
    expect(await after("iva")).toEqual({
      chain: ["published 1", "withdrawn 1", "published 1"],
      read: "Prvi osvrt.",
    });
  });

  it("a draft made at the same moment: whichever is second conflicts, the chain never forks", async () => {
    const one = await published("luka");
    expect(
      await inOrder(
        ["marko", saveAndPublish(one.document, "Drugi osvrt.")],
        ["vesna", withdrawCall(one.document, one.shown)],
        "withdraw_work_conclusion",
      ),
    ).toEqual({ first: [2], second: { value: null, code: "ZD409" } });
    expect(await after("luka")).toEqual({
      chain: ["published 1", "published 1"],
      read: "Drugi osvrt.",
    });
    const two = await published("petra");
    expect(
      await inOrder(
        ["vesna", withdrawCall(two.document, two.shown)],
        ["marko", saveAndPublish(two.document, "Drugi osvrt.")],
        "publish_work_conclusion_package",
      ),
    ).toEqual({ first: [null], second: { value: null, code: "ZD409" } });
    expect(await after("petra")).toEqual({ chain: ["published 1", "withdrawn 1"], read: null });
  });

  it("two withdrawals: the second waits and answers the same, one row and one notice", async () => {
    const { document, shown } = await published("nika");
    expect(
      await inOrder(
        ["vesna", withdrawCall(document, shown)],
        ["marko", withdrawCall(document, shown)],
        "withdraw_work_conclusion",
      ),
    ).toEqual({ first: [null], second: { value: [null], code: null } });
    expect(await after("nika")).toEqual({ chain: ["published 1", "withdrawn 1"], read: null });
  });
});
