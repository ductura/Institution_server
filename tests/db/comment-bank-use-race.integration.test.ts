import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// ARH-E7: a co-teacher's use of a shared bank entry against the owner who ends the sharing or
// deletes the entry at the same moment. collaboration.record_comment_template_use locks the entry
// before it writes the co-teacher's count, so the later call always waits for the earlier one: a
// use after the end of the sharing is refused like an unknown entry, and a deletion leaves no
// count behind. pgTAP runs in one connection; this test holds two app connections open at once.
// Every institution, person, course and token is random and synthetic.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const APP_URL = process.env.APP_DATABASE_URL ?? "";

const suffix = randomBytes(4).toString("hex");
const institution = randomUUID();
const course = randomUUID();
const owner = { id: randomUUID(), token: randomBytes(32).toString("base64url") };
const coTeacher = { id: randomUUID(), token: randomBytes(32).toString("base64url") };
let entry = "";

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 1 });
const app = new pg.Pool({ connectionString: APP_URL, max: 3 });

const USE = "SELECT uses FROM collaboration.record_comment_template_use($1)";
const UNSHARE =
  "SELECT collaboration.update_comment_template($1::uuid, 'Izmišljeno.', 'q', NULL, NULL, NULL::uuid)";
const DELETE = "SELECT collaboration.delete_comment_template($1::uuid)";

/** Opens a READ COMMITTED transaction as the person with `token`. */
async function begin(token: string): Promise<pg.PoolClient> {
  const client = await app.connect();
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  await client.query("SELECT pg_catalog.set_config('app.session_token', $1, true)", [token]);
  return client;
}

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

const pidOf = async (client: pg.PoolClient) =>
  (await client.query<{ pid: number }>("SELECT pg_catalog.pg_backend_pid() AS pid")).rows[0]!.pid;

type Call = { token: string; sql: string };

/** The first call holds its transaction open; the second must wait for it, then gives its outcome. */
async function race(first: Call, second: Call): Promise<string | undefined> {
  const holder = await begin(first.token);
  const waiter = await begin(second.token);
  try {
    await holder.query(first.sql, [entry]);
    const pid = await pidOf(waiter);
    const answer = waiter.query(second.sql, [entry]).then(
      () => "ok",
      (error: { code?: string }) => error.code,
    );
    await waitUntilBlocked(pid);
    await holder.query("COMMIT");
    const code = await answer;
    await waiter.query(code === "ok" ? "COMMIT" : "ROLLBACK");
    return code;
  } finally {
    // On a failure neither transaction may outlive the test (a ROLLBACK after the end is a no-op).
    await Promise.allSettled([holder.query("ROLLBACK"), waiter.query("ROLLBACK")]);
    holder.release();
    waiter.release();
  }
}

const countOf = async (table: "comment_template" | "comment_template_use") =>
  (
    await admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM collaboration.${table} WHERE institution_id = $1`,
      [institution],
    )
  ).rows[0]!.n;

beforeAll(async () => {
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    institution,
    `it-bank-${suffix}`,
  ]);
  for (const [name, person] of Object.entries({ owner, coTeacher })) {
    await admin.query(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        person.id,
        institution,
        `https://issuer-${suffix}.test`,
        `sub-${name}`,
        `${name}@it-bank-${suffix}.example`,
      ],
    );
    await admin.query(
      `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
       VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
      [person.token, person.id, institution],
    );
    await admin.query(
      `INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at)
       VALUES ($1, $2, 'teacher', now())`,
      [institution, person.id],
    );
  }
  await admin.query(
    `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
     VALUES ($1, $2, 'Kolegij (test)', '2026/2027', 'partially_allowed', $3)`,
    [course, institution, owner.id],
  );
  await admin.query(
    `INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
     VALUES ($1, $2, $3, 'teacher'), ($1, $2, $4, 'teacher')`,
    [course, institution, owner.id, coTeacher.id],
  );
});

beforeEach(async () => {
  await admin.query("DELETE FROM collaboration.comment_template_use WHERE institution_id = $1", [
    institution,
  ]);
  await admin.query("DELETE FROM collaboration.comment_template WHERE institution_id = $1", [
    institution,
  ]);
  const client = await begin(owner.token);
  try {
    const { rows } = await client.query<{ id: string }>(
      `SELECT template_id AS id
         FROM collaboration.create_comment_template('Izmišljeno.', 'q', NULL, NULL, $1::uuid)`,
      [course],
    );
    entry = rows[0]!.id;
    await client.query("COMMIT");
  } finally {
    // A no-op after the COMMIT; after a failure the pool must not get an open transaction back.
    await client.query("ROLLBACK");
    client.release();
  }
});

afterAll(async () => {
  // Some of these rows are append-only even for the superuser, so they go with the triggers
  // off, in one transaction.
  try {
    await admin.query("BEGIN");
    await admin.query("SET LOCAL session_replication_role = replica");
    for (const table of [
      "collaboration.comment_template_use",
      "collaboration.comment_template",
      "institution.course_member",
      "institution.course",
      "institution.institution_role",
      "identity.session",
      "identity.user_account",
    ])
      await admin.query(`DELETE FROM ${table} WHERE institution_id = $1`, [institution]);
    await admin.query("DELETE FROM identity.institution WHERE id = $1", [institution]);
    await admin.query("COMMIT");
  } finally {
    await app.end();
    await admin.end();
  }
});

describe("a co-teacher's use of a shared bank entry, under concurrency", () => {
  const use = { token: coTeacher.token, sql: USE };

  it("is refused when the owner ends the sharing first", async () => {
    expect(await race({ token: owner.token, sql: UNSHARE }, use)).toBe("ZD403");
    expect(await countOf("comment_template_use")).toBe(0);
  });

  it("is refused when the owner deletes the entry first", async () => {
    expect(await race({ token: owner.token, sql: DELETE }, use)).toBe("ZD403");
    expect(await countOf("comment_template_use")).toBe(0);
  });

  it("holds off a deletion, which then removes the new count too", async () => {
    expect(await race(use, { token: owner.token, sql: DELETE })).toBe("ok");
    expect(await countOf("comment_template")).toBe(0);
    expect(await countOf("comment_template_use")).toBe(0);
  });
});
