import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// STU-PRODUZENJE-ZAHTJEV (Codex review on the train #1511): at most one open deadline request of any
// kind per student and assignment, whichever route asks. institution.request_deadline_extension (the
// new route) and institution.request_deadline_change (the older one, NF-S-PRODULJ-SRV) take the same
// advisory lock of the student and the assignment before they look for an open request, so a call of
// one route that comes while the other's transaction is still open waits for it, then sees its request
// and answers ZD409 (409 conflict). pgTAP runs in one connection; this test holds two app connections
// open at once, in both orders: the first route keeps its transaction open, the second must wait on
// the lock (seen in pg_stat_activity), and only then does the first commit. ARH-E1b: the form of
// request_deadline_extension with a kind and a request key, the one the server calls, takes the
// same lock; two calls with one key at once answer one request. Every institution,
// person, course, assignment and token is random and synthetic.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const APP_URL = process.env.APP_DATABASE_URL ?? "";

const suffix = randomBytes(4).toString("hex");
const institution = randomUUID();
const teacher = randomUUID();
const course = randomUUID();
const assignment = randomUUID();
/** One student per race, so no race meets a request of another. */
const NAMES = ["first", "second", "third", "fourth", "fifth", "sixth"] as const;
type Name = (typeof NAMES)[number];
const each = (value: () => string) =>
  Object.fromEntries(NAMES.map((name) => [name, value()])) as Record<Name, string>;
const students = each(randomUUID);
const tokens = each(() => randomBytes(32).toString("base64url"));

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 1 });
const app = new pg.Pool({ connectionString: APP_URL, max: 3 });

const NEW_ROUTE = `SELECT id FROM institution.request_deadline_extension($1, 'technical', 'Kvar računala.',
                     now() + interval '40 days')`;
/** The form with a kind and a key (ARH-E1b); the time is fixed so that a repeat has the same body. */
const keyed = (kind: "extension" | "late_exception", key: string | null) =>
  `SELECT id FROM institution.request_deadline_extension($1, '${kind}', 'technical', 'Kvar računala.',
     date_trunc('day', now()) + interval '42 days', ${key === null ? "NULL" : `'${key}'`})`;
const OLD_ROUTE = `SELECT id FROM institution.request_deadline_change($1, 'late_exception',
                     now() + interval '45 days', 'Kasnim.')`;

/** Opens a READ COMMITTED transaction as the student with `token`. */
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

/**
 * The first call asks and holds its transaction; the second must wait. Answers the SQLSTATE of the
 * second's refusal, or how its request relates to the first's.
 */
async function race(token: string, first: string, second: string): Promise<string | undefined> {
  const holder = await begin(token);
  const waiter = await begin(token);
  try {
    const made = (await holder.query<{ id: string }>(first, [assignment])).rows[0]!.id;
    const pid = await pidOf(waiter);
    const answer = waiter.query<{ id: string }>(second, [assignment]).then(
      ({ rows }) => (rows[0]?.id === made ? "same request" : "another request"),
      (error: { code?: string }) => error.code,
    );
    await waitUntilBlocked(pid);
    await holder.query("COMMIT");
    const code = await answer;
    await waiter.query("ROLLBACK");
    return code;
  } finally {
    // On a failure neither transaction may outlive the test (a ROLLBACK after the end is a no-op).
    await Promise.allSettled([holder.query("ROLLBACK"), waiter.query("ROLLBACK")]);
    holder.release();
    waiter.release();
  }
}

const pending = async (student: string) =>
  (
    await admin.query<{ kind: string }>(
      `SELECT kind FROM institution.deadline_request
        WHERE assignment_id = $1 AND student_id = $2 AND state = 'pending' ORDER BY seq`,
      [assignment, student],
    )
  ).rows.map((row) => row.kind);

beforeAll(async () => {
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    institution,
    `it-rokz-${suffix}`,
  ]);
  for (const [id, name] of [
    [teacher, "nastavnik"],
    ...NAMES.map((name) => [students[name], `student-${name}`] as const),
  ] as const)
    await admin.query(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        id,
        institution,
        `https://issuer-${suffix}.test`,
        `sub-${name}`,
        `${name}@it-rokz-${suffix}.example`,
      ],
    );
  for (const name of NAMES)
    await admin.query(
      `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
       VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
      [tokens[name], students[name], institution],
    );
  await admin.query(
    `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
     VALUES ($1, $2, 'Kolegij (test)', '2026/2027', 'partially_allowed', $3)`,
    [course, institution, teacher],
  );
  await admin.query(
    `INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
     SELECT $1, $2, s, 'student' FROM unnest($3::uuid[]) s`,
    [course, institution, Object.values(students)],
  );
  // The assignment names its current version, so both go in one transaction.
  await admin.query("BEGIN");
  await admin.query(
    `INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
     VALUES ($1, $2, $3, 1, $4)`,
    [assignment, course, institution, teacher],
  );
  // Due in 30 days: both routes are open.
  await admin.query(
    `INSERT INTO institution.assignment_version (
       assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy, ai_purposes,
       evidence_profile, import_allowed, created_by, institution_id, work_language
     ) VALUES ($1, 1, 'Z', 'Upute za izmišljeni zadatak.', 'essay', now(), now() + interval '30 days',
               'partially_allowed', '{proofreading}', 'extended', true, $2, $3, 'hr')`,
    [assignment, teacher, institution],
  );
  await admin.query("COMMIT");
});

afterAll(async () => {
  // The trail is append-only even for the superuser, so this file's rows go with the triggers
  // off, in one transaction.
  try {
    await admin.query("BEGIN");
    await admin.query("SET LOCAL session_replication_role = replica");
    for (const table of [
      "audit.deadline_request_event",
      "institution.deadline_request",
      "institution.assignment_version",
      "institution.assignment",
      "institution.course_member",
      "institution.course",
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

describe("one open deadline request across both routes, under concurrency", () => {
  it("an extension request of the new route holds off a late-submission request of the old one", async () => {
    expect(await race(tokens.first, NEW_ROUTE, OLD_ROUTE)).toBe("ZD409");
    expect(await pending(students.first)).toEqual(["extension"]);
  });

  it("a late-submission request of the old route holds off an extension request of the new one", async () => {
    expect(await race(tokens.second, OLD_ROUTE, NEW_ROUTE)).toBe("ZD409");
    expect(await pending(students.second)).toEqual(["late_exception"]);
  });

  it("the form with a kind holds off a request of the old route", async () => {
    expect(await race(tokens.third, keyed("extension", null), OLD_ROUTE)).toBe("ZD409");
    expect(await pending(students.third)).toEqual(["extension"]);
  });

  it("a request of the old route holds off the form with a kind", async () => {
    expect(await race(tokens.fourth, OLD_ROUTE, keyed("extension", null))).toBe("ZD409");
    expect(await pending(students.fourth)).toEqual(["late_exception"]);
  });

  it("two requests of the form with a kind, of different kinds: the second is refused", async () => {
    const [first, second] = [keyed("extension", null), keyed("late_exception", null)];
    expect(await race(tokens.fifth, first, second)).toBe("ZD409");
    expect(await pending(students.fifth)).toEqual(["extension"]);
  });

  it("two calls with one request key at once answer one request", async () => {
    const same = keyed("late_exception", randomUUID());
    expect(await race(tokens.sixth, same, same)).toBe("same request");
    expect(await pending(students.sixth)).toEqual(["late_exception"]);
  });
});
