import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// ARH-S8c-3a: a student begins a work while the teacher turns anonymous grading on. Whichever comes
// first, the other waits for it, and the work ends with exactly one label of that turning on. The
// trigger of a new work must read the state after it gets the lock: a state read before it is the
// one from before the other transaction, and the work would stay without a label. pgTAP runs in one
// connection and sees only that the lock is held; this test holds two connections open at once.
// Every institution, person, course and token is random and synthetic.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(ADMIN_URL, "this test deletes the rows it wrote");
const APP_URL = process.env.APP_DATABASE_URL ?? "";

const suffix = randomBytes(4).toString("hex");
const institution = randomUUID();
const course = randomUUID();
const teacher = { id: randomUUID(), token: randomBytes(32).toString("base64url") };
const student = { id: randomUUID(), token: randomBytes(32).toString("base64url") };
/** One assignment for each order of the two transactions. */
const workFirst = randomUUID();
const switchFirst = randomUUID();

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 3 });
const app = new pg.Pool({ connectionString: APP_URL, max: 1 });

const pidOf = async (client: pg.PoolClient) =>
  (await client.query<{ pid: number }>("SELECT pg_catalog.pg_backend_pid() AS pid")).rows[0]!.pid;

/** Waits until the backend `pid` is blocked on a lock; fails after 10 s. */
async function waitUntilBlocked(pid: number): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const { rows } = await admin.query<{ waiting: boolean }>(
      "SELECT coalesce(wait_event_type = 'Lock', false) AS waiting FROM pg_catalog.pg_stat_activity WHERE pid = $1",
      [pid],
    );
    if (rows[0]?.waiting) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`backend ${pid} never waited on a lock`);
}

/** The student's new work, written as the evidence role; its transaction stays open. */
async function beginWork(client: pg.PoolClient, assignment: string, document: string) {
  const project = randomUUID();
  await client.query(
    "INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES ($1, $2, $3, $4)",
    [project, institution, assignment, student.id],
  );
  await client.query(
    `INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
     VALUES ($1, $2, $3, $4, repeat('a', 64))`,
    [document, institution, project, student.id],
  );
  await client.query(
    `INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
     VALUES ($1, $2, 0, $3, repeat('a', 64))`,
    [document, institution, student.id],
  );
}

const turnOn = (client: pg.PoolClient, assignment: string) =>
  client.query("SELECT collaboration.set_anonymous_grading($1::uuid, true)", [assignment]);

/** Two open transactions: one that writes the work and one that acts as the teacher. */
async function withBoth(
  run: (work: pg.PoolClient, teaching: pg.PoolClient) => Promise<void>,
): Promise<void> {
  const work = await admin.connect();
  const teaching = await app.connect();
  try {
    await work.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await work.query("SET CONSTRAINTS ALL DEFERRED");
    await work.query("SET LOCAL ROLE ductus_evidence");
    await teaching.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await teaching.query("SELECT pg_catalog.set_config('app.session_token', $1, true)", [
      teacher.token,
    ]);
    await run(work, teaching);
  } finally {
    // On a failure neither transaction may outlive the test (a ROLLBACK after the end is a no-op).
    await Promise.allSettled([work.query("ROLLBACK"), teaching.query("ROLLBACK")]);
    work.release();
    teaching.release();
  }
}

/** For each label of the work: whether it belongs to the latest turning on of the assignment. */
async function labelsOf(assignment: string, document: string): Promise<boolean[]> {
  const { rows } = await admin.query<{ latest: boolean }>(
    `SELECT l.event_id = (SELECT max(e.id) FROM collaboration.anonymous_grading_event e
                           WHERE e.assignment_id = $1 AND e.kind = 'enabled') AS latest
       FROM collaboration.anonymous_work_label l
      WHERE l.assignment_id = $1 AND l.document_id = $2`,
    [assignment, document],
  );
  return rows.map((row) => row.latest);
}

async function inOneTransaction(run: (client: pg.PoolClient) => Promise<void>): Promise<void> {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await run(client);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

beforeAll(() =>
  inOneTransaction(async (client) => {
    await client.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      institution,
      `work-label-race-${suffix}`,
    ]);
    for (const [name, person] of Object.entries({ teacher, student })) {
      await client.query(
        `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
         VALUES ($1, $2, 'https://idp.example.invalid', $3, $4)`,
        [person.id, institution, `${name}-${suffix}`, `${name}-${suffix}@example.invalid`],
      );
      await client.query(
        `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
         VALUES (pg_catalog.sha256(pg_catalog.convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
        [person.token, person.id, institution],
      );
    }
    await client.query(
      `INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at)
       VALUES ($1, $2, 'teacher', now())`,
      [institution, teacher.id],
    );
    await client.query(
      `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
       VALUES ($1, $2, 'Izmišljeni kolegij', '2026/2027', 'partially_allowed', $3)`,
      [course, institution, teacher.id],
    );
    await client.query(
      `INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
       VALUES ($1, $2, $3, 'teacher'), ($1, $2, $4, 'student')`,
      [course, institution, teacher.id, student.id],
    );
    for (const assignment of [workFirst, switchFirst]) {
      await client.query(
        `INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
         VALUES ($1, $2, $3, 1, $4)`,
        [assignment, course, institution, teacher.id],
      );
      await client.query(
        `INSERT INTO institution.assignment_version
           (assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
            ai_purposes, evidence_profile, import_allowed, created_by)
         VALUES ($1, 1, 'Izmišljeni zadatak', 'Izmišljeno.', 'essay', now() - interval '1 day',
                 now() + interval '7 days', 'partially_allowed', ARRAY[]::text[], 'extended', false, $2)`,
        [assignment, teacher.id],
      );
      await client.query(
        `INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
         VALUES ($1, 1, $2, $3)`,
        [assignment, student.id, institution],
      );
    }
  }),
);

afterAll(async () => {
  try {
    await inOneTransaction(async (client) => {
      await client.query("SET LOCAL session_replication_role = replica");
      await client.query(
        "DELETE FROM institution.assignment_version WHERE assignment_id = ANY ($1::uuid[])",
        [[workFirst, switchFirst]],
      );
      for (const table of [
        "collaboration.anonymous_work_label",
        "collaboration.anonymous_grading_key",
        "collaboration.anonymous_grading_event",
        "audit.access_log",
        "evidence.document_revision",
        "evidence.document",
        "evidence.project",
        "institution.notice_acknowledgment",
        "institution.assignment",
        "institution.course_member",
        "institution.course",
        "institution.institution_role",
        "identity.session",
        "identity.user_account",
      ]) {
        await client.query(`DELETE FROM ${table} WHERE institution_id = $1`, [institution]);
      }
      await client.query("DELETE FROM identity.institution WHERE id = $1", [institution]);
    });
  } finally {
    await Promise.all([app.end(), admin.end()]);
  }
});

describe("a work that begins while anonymous grading is turned on", () => {
  it("gets its label from the turning on that waited for it", async () => {
    const document = `work-first-${suffix}`;
    await withBoth(async (work, teaching) => {
      await beginWork(work, workFirst, document);
      const pid = await pidOf(teaching);
      const on = turnOn(teaching, workFirst);
      on.catch(() => undefined);
      await waitUntilBlocked(pid);
      await work.query("COMMIT");
      await on;
      await teaching.query("COMMIT");
    });
    expect(await labelsOf(workFirst, document)).toEqual([true]);
  });

  it("gets its label itself when it waited for the turning on", async () => {
    const document = `switch-first-${suffix}`;
    await withBoth(async (work, teaching) => {
      await turnOn(teaching, switchFirst);
      const pid = await pidOf(work);
      const begun = beginWork(work, switchFirst, document);
      begun.catch(() => undefined);
      await waitUntilBlocked(pid);
      await teaching.query("COMMIT");
      await begun;
      await work.query("COMMIT");
    });
    expect(await labelsOf(switchFirst, document)).toEqual([true]);
  });
});
