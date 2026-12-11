import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type ActorTransaction, createWithActor } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// SRV-PRILOZI-ISTR (independent review of #1494): pgTAP runs in one
// transaction and cannot race a write of a research attachment with a
// submission request. Here two real sessions do. app.request_submission reads
// the click (clock_timestamp) and then takes the work's document FOR UPDATE;
// a write of a research attachment holds the same document FOR SHARE until it
// commits (app.research_attachment_hold). The session that stands in for the
// request does exactly those two steps and then records the request row.
//   1. A write that holds the document first: the request waits on it, the
//      write answers 200 and commits, the request is recorded with a click
//      before the write, and the package contains the written file from its
//      first read on; any later write is ZD423.
//   2. A request that holds the document first: the write waits on it and,
//      once the request commits, is ZD423 and writes nothing.
// Every person, course, file and text is invented; random ids of one random
// institution, removed afterwards. Loopback only.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The research attachment race test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const appName = `it_research_${suffix}`;
const requestName = `it_research_request_${suffix}`;
const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 2 });
const requester = new pg.Pool({
  connectionString: SAFE_ADMIN_URL,
  max: 1,
  application_name: requestName,
});
const app = new pg.Pool({
  connectionString: process.env.APP_DATABASE_URL,
  max: 4,
  application_name: appName,
});
const withActor = createWithActor(app);

const institutionId = randomUUID();
const courseId = randomUUID();
const assignmentId = randomUUID();
const names = ["vesna", "ana", "dora"] as const;
type Name = (typeof names)[number];
const people = Object.fromEntries(
  names.map((name) => [name, { id: randomUUID(), token: randomBytes(32).toString("base64url") }]),
) as Record<Name, { id: string; token: string }>;
const documentOf = (name: Name) => `doc-${name}-prilozi-${suffix}`;
const HASH = "b".repeat(64);

/** Adds a file with the given hash for `name`; the SQLSTATE of a refusal or "ok". */
const add = (sha: string) => async (tx: ActorTransaction) =>
  (
    await tx.query<{ created: boolean }>(
      `SELECT created FROM institution.add_research_attachment($1::uuid, 'dataset', 'anketa.csv', 'text/csv', 64,
         $2, $3, 'Izmisljena anketa', ARRAY['Horvat, A.'], 2026, NULL, NULL, NULL, true)`,
      [assignmentId, sha, `prilozi-${sha.slice(0, 8)}`],
    )
  ).rows[0]!.created;

const settle = <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ value, code: null as string | null }),
    (error: { code?: string }) => ({ value: null, code: error.code ?? "no code" }),
  );

/** Waits until a session of `name` running `pattern` is blocked by another transaction. */
async function waitForBlocked(name: string, pattern: string, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await admin.query<{ blocked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_stat_activity a
          WHERE a.application_name = $1 AND a.state = 'active' AND a.query ILIKE $2
            AND a.wait_event_type = 'Lock' AND cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0
       ) AS blocked`,
      [name, `%${pattern}%`],
    );
    if (result.rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`${pattern} of ${name} did not wait on another transaction.`);
}

/** Runs `first` as `token` and keeps its transaction open until `release` is called. */
function hold<T>(token: string, first: (tx: ActorTransaction) => Promise<T>) {
  let started!: (value: T) => void;
  let release!: () => void;
  const answered = new Promise<T>((resolve) => {
    started = resolve;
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
  return { answered, release, done };
}

/** The steps of app.request_submission that matter here: the click, then the document FOR UPDATE. */
async function beginRequest(name: Name) {
  const client = await requester.connect();
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  const click = (await client.query<{ at: Date }>("SELECT pg_catalog.clock_timestamp() AS at"))
    .rows[0]!.at;
  const locked = client.query("SELECT 1 FROM evidence.document WHERE id = $1 FOR UPDATE", [
    documentOf(name),
  ]);
  return {
    locked,
    async record() {
      await client.query(
        `INSERT INTO evidence.submission_request (institution_id, assignment_id, assignment_version, project_id,
           document_id, principal_id, revision, content_hash, requested_at)
         VALUES ($1, $2, 1, $3, $4, $5, 1, $6, $7)`,
        [
          institutionId,
          assignmentId,
          `project-${documentOf(name)}`,
          documentOf(name),
          people[name].id,
          HASH,
          click,
        ],
      );
      await client.query("COMMIT");
      client.release();
    },
  };
}

/** The package of the caller's work as "state: hash prefixes". */
const packageOf = async (name: Name) =>
  withActor(people[name].token, async (tx) => {
    const row = (
      await tx.query<{ state: string; attachments: { sha256: string }[] }>(
        "SELECT state, attachments FROM institution.research_attachment_package($1::uuid, NULL)",
        [assignmentId],
      )
    ).rows[0]!;
    return `${row.state}: ${row.attachments.map((item) => item.sha256.slice(0, 5)).join("|") || "-"}`;
  });

beforeAll(async () => {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET CONSTRAINTS ALL DEFERRED");
    await client.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      institutionId,
      `it-prilozi-${suffix}`,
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
    await client.query(
      "INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at) VALUES ($1, $2, 'teacher', now())",
      [institutionId, people.vesna.id],
    );
    await client.query(
      `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
       VALUES ($1, $2, $3, '2026/2027', 'partially_allowed', $4)`,
      [courseId, institutionId, `Izmisljeni kolegij ${suffix}`, people.vesna.id],
    );
    for (const name of names)
      await client.query(
        "INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES ($1, $2, $3, $4)",
        [courseId, institutionId, people[name].id, name === "vesna" ? "teacher" : "student"],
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
    for (const name of ["ana", "dora"] as const) {
      const document = documentOf(name);
      await client.query(
        "INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id) VALUES ($1, 1, $2, $3)",
        [assignmentId, people[name].id, institutionId],
      );
      await client.query(
        "INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES ($1, $2, $3, $4)",
        [`project-${document}`, institutionId, assignmentId, people[name].id],
      );
      await client.query(
        `INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision, current_content_hash)
         VALUES ($1, $2, $3, $4, 1, $5)`,
        [document, institutionId, `project-${document}`, people[name].id, HASH],
      );
      await client.query(
        `INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
         VALUES ($1, $2, 0, NULL, $3, $4), ($1, $2, 1, 0, $3, $5)`,
        [document, institutionId, people[name].id, "a".repeat(64), HASH],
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
    await requester.end();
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
    for (const table of [
      "institution.research_attachment_version",
      "institution.research_attachment",
      "evidence.submission_request",
      "audit.access_log",
      "evidence.document_revision",
      "evidence.document",
      "evidence.project",
      "institution.notice_acknowledgment",
    ]) {
      await client.query(`DELETE FROM ${table} WHERE institution_id = $1`, [institutionId]);
    }
    await client.query("DELETE FROM institution.assignment_version WHERE assignment_id = $1", [
      assignmentId,
    ]);
    for (const table of [
      "institution.assignment",
      "institution.course_member",
      "institution.course",
      "institution.institution_role",
      "identity.session",
      "identity.user_account",
    ]) {
      await client.query(`DELETE FROM ${table} WHERE institution_id = $1`, [institutionId]);
    }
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

describe("a research attachment write and a submission request of the same work", () => {
  it("lets a request wait for a write that holds the document, and the package keeps the file", async () => {
    expect(await packageOf("ana")).toBe("none: -");
    const write = hold(people.ana.token, add("1".repeat(64)));
    expect(await write.answered).toBe(true);
    const request = await beginRequest("ana");
    const locked = settle(request.locked);
    await waitForBlocked(requestName, "FOR UPDATE");
    write.release();
    expect(await write.done).toBe(true);
    expect((await locked).code).toBeNull();
    await request.record();
    // The click is before the write, yet the file committed before the request: it is in the package.
    expect(await packageOf("ana")).toBe("ceka: 11111");
    expect(await settle(withActor(people.ana.token, add("2".repeat(64))))).toMatchObject({
      code: "ZD423",
    });
    expect(await packageOf("ana")).toBe("ceka: 11111");
  });

  it("lets a write wait for a request that holds the document, then refuses it", async () => {
    const request = await beginRequest("dora");
    await request.locked;
    const write = settle(withActor(people.dora.token, add("3".repeat(64))));
    await waitForBlocked(appName, "add_research_attachment");
    await request.record();
    expect(await write).toMatchObject({ code: "ZD423" });
    expect(await packageOf("dora")).toBe("ceka: -");
  });
});
