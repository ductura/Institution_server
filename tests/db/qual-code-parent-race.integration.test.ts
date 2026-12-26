import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// STE-KOD-2-SRV: two changes of one codebook at the same moment. app.set_qual_code_parent and
// app.delete_qual_code take the same advisory lock of the owner before they read the codebook, so
// the later call waits for the earlier one and then sees its result: two moves cannot close a loop
// together, and a code cannot go under one that is just being deleted. pgTAP runs in one
// connection; this test holds two app connections open at once. Every institution, person, code
// and token is random and synthetic.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const APP_URL = process.env.APP_DATABASE_URL ?? "";

const suffix = randomBytes(4).toString("hex");
const institution = randomUUID();
const student = randomUUID();
const token = randomBytes(32).toString("base64url");
let upper = "";
let lower = "";

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 1 });
const app = new pg.Pool({ connectionString: APP_URL, max: 3 });

type Call = { sql: string; values: unknown[] };
const move = (id: string, parentId: string): Call => ({
  sql: "SELECT app.set_qual_code_parent($1::uuid, $2::uuid)",
  values: [id, parentId],
});
const remove = (id: string): Call => ({
  sql: "SELECT app.delete_qual_code($1::uuid, false)",
  values: [id],
});

/** Opens a READ COMMITTED transaction as the student. */
async function begin(): Promise<pg.PoolClient> {
  const client = await app.connect();
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  await client.query("SELECT pg_catalog.set_config('app.session_token', $1, true)", [token]);
  return client;
}

/** Waits until the backend `pid` is blocked on an advisory lock; fails after 10 s. */
async function waitUntilBlocked(pid: number): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const { rows } = await admin.query<{ waiting: boolean }>(
      `SELECT coalesce(wait_event_type = 'Lock' AND wait_event = 'advisory', false) AS waiting
         FROM pg_catalog.pg_stat_activity WHERE pid = $1`,
      [pid],
    );
    if (rows[0]?.waiting) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`backend ${pid} never waited on the lock of the codebook`);
}

/** The first call holds its transaction open; the second must wait for it, then gives its outcome. */
async function race(first: Call, second: Call): Promise<string | undefined> {
  const holder = await begin();
  const waiter = await begin();
  try {
    await holder.query(first.sql, first.values);
    const { rows } = await waiter.query<{ pid: number }>(
      "SELECT pg_catalog.pg_backend_pid() AS pid",
    );
    const answer = waiter.query(second.sql, second.values).then(
      () => "ok",
      (error: { code?: string }) => error.code,
    );
    await waitUntilBlocked(rows[0]!.pid);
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

/** The codebook as [code, its parent], in the owner's order. */
const codebook = async () =>
  (
    await admin.query<{ id: string; parentId: string | null }>(
      'SELECT id, parent_id AS "parentId" FROM institution.qual_code WHERE institution_id = $1 ORDER BY ord',
      [institution],
    )
  ).rows.map((row) => [row.id, row.parentId]);

beforeAll(async () => {
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    institution,
    `it-kod-${suffix}`,
  ]);
  await admin.query(
    `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
     VALUES ($1, $2, $3, 'sub-student', $4)`,
    [
      student,
      institution,
      `https://issuer-${suffix}.invalid`,
      `student@it-kod-${suffix}.example.invalid`,
    ],
  );
  await admin.query(
    `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
     VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
    [token, student, institution],
  );
});

beforeEach(async () => {
  await admin.query("DELETE FROM institution.qual_code WHERE institution_id = $1", [institution]);
  const client = await begin();
  try {
    const create = async (name: string) =>
      (await client.query<{ id: string }>("SELECT app.create_qual_code($1, NULL) AS id", [name]))
        .rows[0]!.id;
    upper = await create("Izmišljeni kod A");
    lower = await create("Izmišljeni kod B");
    await client.query("COMMIT");
  } finally {
    // A no-op after the COMMIT; after a failure the pool must not get an open transaction back.
    await client.query("ROLLBACK");
    client.release();
  }
});

afterAll(async () => {
  try {
    await admin.query("DELETE FROM institution.qual_code WHERE institution_id = $1", [institution]);
    await admin.query("DELETE FROM identity.session WHERE institution_id = $1", [institution]);
    await admin.query("DELETE FROM identity.user_account WHERE institution_id = $1", [institution]);
    await admin.query("DELETE FROM identity.institution WHERE id = $1", [institution]);
  } finally {
    await app.end();
    await admin.end();
  }
});

describe("a move in the codebook, under concurrency", () => {
  it("is refused when the other session's move would close a loop with it", async () => {
    expect(await race(move(lower, upper), move(upper, lower))).toBe("ZD422");
    expect(await codebook()).toEqual([
      [upper, null],
      [lower, upper],
    ]);
  });

  it("is refused when the other session deletes the new parent first", async () => {
    expect(await race(remove(upper), move(lower, upper))).toBe("ZD422");
    expect(await codebook()).toEqual([[lower, null]]);
  });

  it("is refused when the other session deletes the code itself first", async () => {
    expect(await race(remove(lower), move(lower, upper))).toBe("ZD404");
    expect(await codebook()).toEqual([[upper, null]]);
  });
});
