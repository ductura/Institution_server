import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor } from "../index.ts";

// ARH-S8b: a decision about a peer review and its withdrawal are answered from
// the caller's membership as it is when they are written. pgTAP
// (433-peer-review-work-relation.sql) runs in one transaction and cannot hold
// two open, so here two real connections race. (a) The call waits for the lock
// of the round, and the membership ends while it waits. (b) The call runs while
// the end of the membership is not committed, and waits for it. Both are
// refused with ZD404, and nothing is written.
// Loopback only; random synthetic rows, removed afterwards. Every person,
// course and faculty here is invented.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(SAFE_ADMIN_URL).hostname))
  throw new Error(
    "The peer review race test runs only against a loopback database (DATABASE_URL).",
  );
const suffix = randomBytes(5).toString("hex");
const applicationName = `it_peer_review_race_${suffix}`;
const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 2 });
// The login exists only while this file runs.
const login = `it_peer_review_race_${suffix}`;
const password = randomBytes(24).toString("hex");
const appUrl = new URL(SAFE_ADMIN_URL);
appUrl.username = login;
appUrl.password = password;
const app = new pg.Pool({
  connectionString: appUrl.href,
  max: 3,
  application_name: applicationName,
});
const withActor = createWithActor(app);
const faculty = randomUUID();
const course = randomUUID();
const assignment = randomUUID();
const round = randomUUID();
// The review still to be decided, and the published one.
const pending = { task: randomUUID(), review: randomUUID(), work: randomUUID() };
const published = { task: randomUUID(), review: randomUUID(), work: randomUUID() };
const person = () => ({ id: randomUUID(), token: randomBytes(32).toString("base64url") });
const people = {
  holder: person(),
  decidingLater: person(),
  decidingNow: person(),
  withdrawingLater: person(),
  withdrawingNow: person(),
  studentA: person(),
  studentB: person(),
};
type Name = keyof typeof people;
const teachers: Name[] = [
  "holder",
  "decidingLater",
  "decidingNow",
  "withdrawingLater",
  "withdrawingNow",
];
const names = Object.keys(people) as Name[];

const DECIDE = "SELECT app.moderate_peer_review($1, $2, 'approve', NULL)";
const WITHDRAW = "SELECT app.withdraw_peer_review($1, $2, 'Izmisljen razlog')";
const END_MEMBERSHIP = `UPDATE institution.course_member SET member_to = clock_timestamp()
  WHERE course_id = $1 AND user_id = $2 AND role = 'teacher' AND member_to IS NULL`;

async function waitForBlocked(pattern: string, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await admin.query<{ blocked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_stat_activity a
          WHERE a.application_name = $1 AND a.state = 'active' AND a.query ILIKE $2
            AND cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0
       ) AS blocked`,
      [applicationName, pattern],
    );
    if (result.rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`No ${pattern} call reached PostgreSQL and waited on the open transaction.`);
}

const outcomeOf = (name: Name, sql: string, values: unknown[]) =>
  withActor(people[name].token, (tx) => tx.query(sql, values)).then(
    () => "committed",
    (error: { code?: string; message?: string }) => `${error.code} ${error.message}`,
  );

const written = async () =>
  (
    await admin.query<{ decided: string[]; reviews: string[]; withdrawn: string[] }>(
      `SELECT ARRAY(SELECT teacher_id::text FROM institution.peer_review_decision WHERE assignment_id = $1) AS decided,
              ARRAY(SELECT id::text FROM institution.peer_review WHERE assignment_id = $1 ORDER BY submitted_at) AS reviews,
              ARRAY(SELECT teacher_id::text FROM institution.peer_review_withdrawal WHERE assignment_id = $1) AS withdrawn`,
      [assignment],
    )
  ).rows[0]!;
const NOTHING_NEW = { decided: [], reviews: [published.review], withdrawn: [] };

beforeAll(async () => {
  const role = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_app', $1::text, $2::text) AS ddl",
    [login, password],
  );
  await admin.query(role.rows[0]!.ddl);
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    faculty,
    `review-race-${suffix}`,
  ]);
  await admin.query(
    "INSERT INTO institution.institution_settings (institution_id, display_name) VALUES ($1, 'Izmisljeni fakultet recenzije')",
    [faculty],
  );
  for (const name of names) {
    await admin.query(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, 'https://issuer.example', $3, $4)`,
      [people[name].id, faculty, `${suffix}-${name}`, `${suffix}-${name}@review-race.example`],
    );
    await admin.query(
      "INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at) VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now()+interval '1 hour')",
      [people[name].token, people[name].id, faculty],
    );
  }
  for (const name of teachers)
    await admin.query(
      "INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at) VALUES ($1, $2, 'teacher', now())",
      [faculty, people[name].id],
    );
  await admin.query(
    `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
     VALUES ($1, $2, 'Izmisljeni kolegij recenzije', '2026/2027', 'partially_allowed', $3)`,
    [course, faculty, people.holder.id],
  );
  for (const name of names)
    await admin.query(
      "INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES ($1, $2, $3, $4)",
      [course, faculty, people[name].id, teachers.includes(name) ? "teacher" : "student"],
    );
  // One statement: an assignment and its current version refer to each other.
  await admin.query(
    `WITH created AS (
       INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
       VALUES ($1, $2, $3, 1, $4))
     INSERT INTO institution.assignment_version
       (assignment_id, institution_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
        ai_purposes, evidence_profile, import_allowed, created_by)
     VALUES ($1, $3, 1, 'Izmisljeni zadatak', 'Izmisljene upute.', 'essay', now() - interval '1 day',
             now() + interval '1 day', 'partially_allowed', ARRAY[]::text[], 'basic', false, $4)`,
    [assignment, course, faculty, people.holder.id],
  );
  await admin.query(
    `INSERT INTO institution.peer_review_round
       (id, institution_id, assignment_id, opens_at, due_at, reviews_per_student, rubrics, set_by, moderated)
     VALUES ($1, $2, $3, now() - interval '1 hour', now() + interval '1 day', 1,
             '[{"key":"r1","label":"Rubrika 1"},{"key":"r2","label":"Rubrika 2"}]', $4, true)`,
    [round, faculty, assignment, people.holder.id],
  );
  // Only the submitted works the reviews refer to: their evidence is not under test.
  const seeder = await admin.connect();
  try {
    await seeder.query("BEGIN");
    await seeder.query("SET LOCAL session_replication_role = replica");
    for (const [review, reviewer, author] of [
      [pending, people.studentA, people.studentB],
      [published, people.studentB, people.studentA],
    ] as const) {
      await seeder.query(
        `INSERT INTO evidence.submission
           (id, submission_request_id, institution_id, principal_id, assignment_id, assignment_version, revision,
            artifact_hash, requested_at, due_at, recorded_at)
         VALUES ($1, gen_random_uuid(), $2, $3, $4, 1, 0, repeat('a', 64), now(), now() + interval '1 day', now())`,
        [review.work, faculty, author.id, assignment],
      );
      await seeder.query(
        `INSERT INTO institution.peer_review_allocation
           (id, institution_id, assignment_id, round_id, reviewer_id, author_id, author_work_ref)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [review.task, faculty, assignment, round, reviewer.id, author.id, review.work],
      );
      await seeder.query(
        `INSERT INTO institution.peer_review_attempt
           (id, institution_id, assignment_id, task_id, attempt, body_json, submitted_at)
         VALUES ($1, $2, $3, $4, 1, '{}', now())`,
        [review.review, faculty, assignment, review.task],
      );
    }
    await seeder.query(
      `INSERT INTO institution.peer_review (id, institution_id, assignment_id, task_id, body_json, submitted_at)
       VALUES ($1, $2, $3, $4, '{}', now() - interval '1 minute')`,
      [published.review, faculty, assignment, published.task],
    );
    await seeder.query("COMMIT");
  } finally {
    seeder.release();
  }
});

afterAll(async () => {
  await app.end();
  // The records are append-only; only a replica session removes this file's own.
  const cleaner = await admin.connect();
  try {
    await cleaner.query("BEGIN");
    await cleaner.query("SET LOCAL session_replication_role = replica");
    for (const table of [
      "audit.course_member_event",
      "institution.peer_review_withdrawal",
      "institution.peer_review_decision",
      "institution.peer_review",
      "institution.peer_review_attempt",
      "institution.peer_review_allocation",
      "institution.peer_review_round",
      "evidence.submission",
      "institution.course_member",
      "institution.institution_role",
      "institution.institution_settings",
      "identity.session",
    ])
      await cleaner.query(`DELETE FROM ${table} WHERE institution_id = $1`, [faculty]);
    await cleaner.query("DELETE FROM institution.assignment_version WHERE assignment_id = $1", [
      assignment,
    ]);
    await cleaner.query("DELETE FROM institution.assignment WHERE id = $1", [assignment]);
    await cleaner.query("DELETE FROM institution.course WHERE id = $1", [course]);
    await cleaner.query("DELETE FROM identity.user_account WHERE institution_id = $1", [faculty]);
    await cleaner.query("DELETE FROM identity.institution WHERE id = $1", [faculty]);
    await cleaner.query("COMMIT");
  } finally {
    cleaner.release();
  }
  await admin.query(`DROP ROLE IF EXISTS ${login}`);
  await admin.end();
});

describe("a peer review decision racing the end of the caller's membership, two real connections", () => {
  it.each([
    { call: "moderate_peer_review", name: "decidingLater", sql: DECIDE, review: pending.review },
    {
      call: "withdraw_peer_review",
      name: "withdrawingLater",
      sql: WITHDRAW,
      review: published.review,
    },
  ] as const)(
    "$call that waited for the round is answered from the membership after the wait",
    async ({ call, name, sql, review }) => {
      const holding = await admin.connect();
      let outcome: Promise<string>;
      try {
        await holding.query("BEGIN");
        await holding.query("SELECT institution.peer_review_lock($1)", [assignment]);
        outcome = outcomeOf(name, sql, [assignment, review]);
        try {
          await waitForBlocked(`%${call}%`);
          expect((await admin.query(END_MEMBERSHIP, [course, people[name].id])).rowCount).toBe(1);
        } finally {
          await holding.query("COMMIT");
        }
      } finally {
        holding.release();
      }
      expect(await outcome).toBe("ZD404 not found");
      expect(await written()).toEqual(NOTHING_NEW);
    },
  );

  it.each([
    { call: "moderate_peer_review", name: "decidingNow", sql: DECIDE, review: pending.review },
    {
      call: "withdraw_peer_review",
      name: "withdrawingNow",
      sql: WITHDRAW,
      review: published.review,
    },
  ] as const)(
    "$call waits for an uncommitted end of the membership and is then refused",
    async ({ call, name, sql, review }) => {
      const ending = await admin.connect();
      let outcome: Promise<string>;
      try {
        await ending.query("BEGIN");
        await ending.query(END_MEMBERSHIP, [course, people[name].id]);
        outcome = outcomeOf(name, sql, [assignment, review]);
        try {
          await waitForBlocked(`%${call}%`);
        } finally {
          await ending.query("COMMIT");
        }
      } finally {
        ending.release();
      }
      expect(await outcome).toBe("ZD404 not found");
      expect(await written()).toEqual(NOTHING_NEW);
    },
  );

  it("the same calls of a teacher whose membership lasts are written", async () => {
    expect(await outcomeOf("holder", DECIDE, [assignment, pending.review])).toBe("committed");
    expect(await outcomeOf("holder", WITHDRAW, [assignment, published.review])).toBe("committed");
    expect(await written()).toEqual({
      decided: [people.holder.id],
      reviews: [published.review, pending.review],
      withdrawn: [people.holder.id],
    });
  });
});
