import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// STE-UPI-1-SRV: two teachers of a course publish and withdraw the results of one questionnaire at
// the same moment. app.publish_questionnaire_results locks the questionnaire before it reads the
// publication, and the withdrawal writes the same row, so the later call always waits for the
// earlier one and answers for its result. pgTAP runs in one connection; this test holds two app
// connections open at once. Every institution, person, course and token is random and synthetic.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const APP_URL = process.env.APP_DATABASE_URL ?? "";

const suffix = randomBytes(4).toString("hex");
const institution = randomUUID();
const course = randomUUID();
const first = { id: randomUUID(), token: randomBytes(32).toString("base64url") };
const second = { id: randomUUID(), token: randomBytes(32).toString("base64url") };
let questionnaire = "";

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 1 });
const app = new pg.Pool({ connectionString: APP_URL, max: 3 });

const PUBLISH = "SELECT app.publish_questionnaire_results($1::uuid)";
const WITHDRAW = "SELECT app.withdraw_questionnaire_results($1::uuid)";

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

/** The first teacher's call holds its transaction open; the second's must wait, then gives its outcome. */
async function race(held: string, waiting: string): Promise<string | undefined> {
  const holder = await begin(first.token);
  const waiter = await begin(second.token);
  try {
    await holder.query(held, [questionnaire]);
    const { rows } = await waiter.query<{ pid: number }>(
      "SELECT pg_catalog.pg_backend_pid() AS pid",
    );
    const answer = waiter.query(waiting, [questionnaire]).then(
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

/** One call of the first teacher, on its own. */
async function call(sql: string): Promise<void> {
  const client = await begin(first.token);
  try {
    await client.query(sql, [questionnaire]);
    await client.query("COMMIT");
  } finally {
    // A no-op after the COMMIT; after a failure the pool must not get an open transaction back.
    await client.query("ROLLBACK");
    client.release();
  }
}

/** The trail of the questionnaire, oldest first: which change, and whose. */
const trail = async () =>
  (
    await admin.query<{ step: string }>(
      `SELECT kind || ' ' || CASE actor_id WHEN $2::uuid THEN 'first' WHEN $3::uuid THEN 'second' END AS step
         FROM audit.questionnaire_results_event WHERE questionnaire_id = $1 ORDER BY occurred_at`,
      [questionnaire, first.id, second.id],
    )
  ).rows.map(({ step }) => step);

const isPublished = async () =>
  (
    await admin.query<{ published: boolean }>(
      "SELECT results_published_at IS NOT NULL AS published FROM institution.questionnaire WHERE id = $1",
      [questionnaire],
    )
  ).rows[0]!.published;

beforeAll(async () => {
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    institution,
    `it-upitnik-${suffix}`,
  ]);
  for (const [name, person] of Object.entries({ first, second })) {
    await admin.query(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        person.id,
        institution,
        `https://issuer-${suffix}.invalid`,
        `sub-${name}`,
        `${name}@it-upitnik-${suffix}.example.invalid`,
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
    [course, institution, first.id],
  );
  await admin.query(
    `INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
     VALUES ($1, $2, $3, 'teacher'), ($1, $2, $4, 'teacher')`,
    [course, institution, first.id, second.id],
  );
});

// A closed questionnaire with the least number of sheets, not published.
beforeEach(async () => {
  questionnaire = randomUUID();
  await admin.query(
    `INSERT INTO institution.questionnaire (id, institution_id, course_id, author_id, title, state)
     VALUES ($1, $2, $3, $4, 'Izmišljeni upitnik', 'closed')`,
    [questionnaire, institution, course, first.id],
  );
  await admin.query(
    `INSERT INTO institution.questionnaire_response (institution_id, questionnaire_id)
     SELECT $1::uuid, $2::uuid FROM generate_series(1, 5)`,
    [institution, questionnaire],
  );
});

afterAll(async () => {
  const cleaner = await admin.connect();
  try {
    await cleaner.query("BEGIN");
    // Disposable synthetic rows only; the append-only triggers stay active in normal operation.
    await cleaner.query("SET LOCAL session_replication_role = replica");
    for (const table of [
      "audit.questionnaire_results_event",
      "institution.questionnaire_response",
      "institution.questionnaire",
      "institution.course_member",
      "institution.course",
      "institution.institution_role",
      "identity.session",
      "identity.user_account",
    ]) {
      await cleaner.query(`DELETE FROM ${table} WHERE institution_id = $1`, [institution]);
    }
    await cleaner.query("DELETE FROM identity.institution WHERE id = $1", [institution]);
    await cleaner.query("COMMIT");
  } finally {
    await cleaner.query("ROLLBACK");
    cleaner.release();
    await app.end();
    await admin.end();
  }
});

describe("the publication of the results, under concurrency", () => {
  it("answers a second publication like a repeat, not as a conflict", async () => {
    expect(await race(PUBLISH, PUBLISH)).toBe("ok");
    expect(await isPublished()).toBe(true);
    expect(await trail()).toEqual(["published first"]);
  });

  it("takes back a publication that was just being made", async () => {
    expect(await race(PUBLISH, WITHDRAW)).toBe("ok");
    expect(await isPublished()).toBe(false);
    expect(await trail()).toEqual(["published first", "withdrawn second"]);
  });

  it("publishes again after a withdrawal that was just being made", async () => {
    await call(PUBLISH);
    expect(await race(WITHDRAW, PUBLISH)).toBe("ok");
    expect(await isPublished()).toBe(true);
    expect(await trail()).toEqual(["published first", "withdrawn first", "published second"]);
  });
});
