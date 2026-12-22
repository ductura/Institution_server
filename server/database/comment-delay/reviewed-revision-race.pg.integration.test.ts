import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createWithActor } from "../index.ts";

// ARH-C1: one teacher marks two seen revisions of a work at once, from two
// devices; the same with the mark that names no revision (mark_work_reviewed);
// and two teachers of the work, whose marks are their own. pgTAP
// (433-reviewed-revision-seen.sql) runs in one transaction and cannot hold two
// open, so here two real connections race, in both orders. The second call of
// one teacher waits for the first; the mark that stays is the newer revision.
// Loopback only; random synthetic rows, removed afterwards. Every person,
// course and faculty here is invented.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(SAFE_ADMIN_URL).hostname))
  throw new Error(
    "The reviewed revision race test runs only against a loopback database (DATABASE_URL).",
  );
const suffix = randomBytes(5).toString("hex");
const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 2 });
// The login exists only while this file runs.
const login = `it_reviewed_race_${suffix}`;
const password = randomBytes(24).toString("hex");
const appUrl = new URL(SAFE_ADMIN_URL);
appUrl.username = login;
appUrl.password = password;
const app = new pg.Pool({ connectionString: appUrl.href, max: 2, application_name: login });
const withActor = createWithActor(app);
const faculty = randomUUID();
const course = randomUUID();
const assignment = randomUUID();
const work = `doc-${suffix}`;
const person = () => ({ id: randomUUID(), token: randomBytes(32).toString("base64url") });
const people = { teacher: person(), student: person(), second: person() };

const MARK_CURRENT = `SELECT reviewed_revision::int AS revision
  FROM collaboration.mark_work_reviewed($1)`;
const MARK = `SELECT reviewed_revision::int AS revision
  FROM collaboration.mark_work_reviewed_v2($1, $2::bigint)`;

/** Marks the seen revision, or the current one ("current": the call that names none). */
const mark = (
  seen: number | "current",
  afterMark: () => Promise<void> = async () => {},
  { token } = people.teacher,
) =>
  withActor(token, async (tx) => {
    const { rows } =
      seen === "current"
        ? await tx.query(MARK_CURRENT, [work])
        : await tx.query(MARK, [work, seen]);
    await afterMark();
    return (rows[0] as { revision: number }).revision;
  });

async function waitForBlocked(timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await admin.query<{ blocked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_stat_activity a
          WHERE a.application_name = $1 AND a.state = 'active'
            AND a.query ILIKE '%mark_work_reviewed%'
            AND cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0
       ) AS blocked`,
      [login],
    );
    if (result.rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("The second mark did not wait on the open transaction of the first.");
}

const stored = async ({ id } = people.teacher) =>
  (
    await admin.query(
      "SELECT reviewed_revision::int AS revision FROM collaboration.work_review WHERE document_id = $1 AND teacher_id = $2",
      [work, id],
    )
  ).rows;

/** Holds a mark open after its write, until `release`. */
async function holdOpen(seen: number | "current") {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let ran!: () => void;
  const started = new Promise<void>((resolve) => {
    ran = resolve;
  });
  const holding = mark(seen, () => {
    ran();
    return gate;
  });
  await Promise.race([started, holding]);
  return { holding, release };
}

beforeAll(async () => {
  await admin.query(`CREATE ROLE ${login} LOGIN PASSWORD '${password}' IN ROLE ductus_app`);
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    faculty,
    `reviewed-race-${suffix}`,
  ]);
  for (const [name, { id, token }] of Object.entries(people)) {
    await admin.query(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, 'https://issuer.example', $3, $4)`,
      [id, faculty, `${suffix}-${name}`, `${suffix}-${name}@reviewed-race.example`],
    );
    await admin.query(
      "INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at) VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now()+interval '1 hour')",
      [token, id, faculty],
    );
  }
  for (const { id } of [people.teacher, people.second])
    await admin.query(
      "INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at) VALUES ($1, $2, 'teacher', now())",
      [faculty, id],
    );
  await admin.query(
    `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
     VALUES ($1, $2, 'Izmisljeni kolegij', '2026/2027', 'partially_allowed', $3)`,
    [course, faculty, people.teacher.id],
  );
  for (const [name, { id }] of Object.entries(people))
    await admin.query(
      "INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES ($1, $2, $3, $4)",
      [course, faculty, id, name === "student" ? "student" : "teacher"],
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
    [assignment, course, faculty, people.teacher.id],
  );
  await admin.query(
    `WITH text AS (SELECT encode(sha256(convert_to('Prvi odlomak.', 'UTF8')), 'hex') AS hash),
     project AS (INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
                 VALUES ($1, $2, $3, $4)),
     document AS (INSERT INTO evidence.document
                    (id, institution_id, project_id, principal_id, current_revision, current_content_hash)
                  SELECT $1, $2, $1, $4, 3, hash FROM text)
     INSERT INTO evidence.document_revision
       (document_id, institution_id, revision, base_revision, principal_id, content_hash)
     SELECT $1, $2, r, CASE WHEN r > 0 THEN r - 1 END, $4, hash FROM text, generate_series(0, 3) r`,
    [work, faculty, assignment, people.student.id],
  );
});

beforeEach(async () => {
  await admin.query("DELETE FROM collaboration.work_review WHERE document_id = $1", [work]);
});

afterAll(async () => {
  await app.end();
  // Some of the records are append-only; only a replica session removes this faculty's own.
  const cleaner = await admin.connect();
  try {
    await cleaner.query("BEGIN");
    await cleaner.query("SET LOCAL session_replication_role = replica");
    const tables = await cleaner.query<{ name: string }>(
      `SELECT format('%I.%I', c.table_schema, c.table_name) AS name
         FROM information_schema.columns c
         JOIN information_schema.tables t USING (table_schema, table_name)
        WHERE c.column_name = 'institution_id' AND c.data_type = 'uuid' AND t.table_type = 'BASE TABLE'
          AND c.table_schema IN ('institution', 'identity', 'evidence', 'collaboration', 'audit')`,
    );
    for (const { name } of tables.rows)
      await cleaner.query(`DELETE FROM ${name} WHERE institution_id = $1`, [faculty]);
    await cleaner.query("DELETE FROM identity.institution WHERE id = $1", [faculty]);
    await cleaner.query("COMMIT");
  } finally {
    cleaner.release();
  }
  await admin.query(`DROP ROLE IF EXISTS ${login}`);
  await admin.end();
});

describe("two marks of a work at once, two real connections", () => {
  it.each([
    { order: "the older first", first: 1, second: 2, kept: 2 },
    { order: "the newer first", first: 2, second: 1, kept: 2 },
    // Revision 3 is the current one, which the call without a revision marks.
    { order: "the call without a revision first", first: "current", second: 1, kept: 3 },
    { order: "the call without a revision second", first: 1, second: "current", kept: 3 },
  ] as const)("keeps the newer revision, $order", async ({ first, second, kept }) => {
    const { holding, release } = await holdOpen(first);
    const waiting = mark(second);
    try {
      await waitForBlocked();
    } finally {
      release();
      await Promise.allSettled([holding, waiting]);
    }
    expect(await holding).toBe(first === "current" ? 3 : first);
    expect(await waiting).toBe(kept);
    expect(await stored()).toEqual([{ revision: kept }]);
  });

  it.each([
    { order: "the older first", first: 1, second: 2 },
    { order: "the newer first", first: 2, second: 1 },
  ])("keeps the marks of two teachers apart, $order", async ({ first, second }) => {
    const { holding, release } = await holdOpen(first);
    try {
      // Answers while the first is still open: the marks are two rows, neither waits.
      expect(await mark(second, undefined, people.second)).toBe(second);
      expect(await stored()).toEqual([]);
    } finally {
      release();
      await Promise.allSettled([holding]);
    }
    expect(await holding).toBe(first);
    expect(await stored()).toEqual([{ revision: first }]);
    expect(await stored(people.second)).toEqual([{ revision: second }]);
  });

  it("refuses a revision that is not yet committed and marks it once it is", async () => {
    const writer = await admin.connect();
    try {
      await writer.query("BEGIN");
      await writer.query(
        `INSERT INTO evidence.document_revision
           (document_id, institution_id, revision, base_revision, principal_id, content_hash)
         SELECT document_id, institution_id, 4, 3, principal_id, content_hash
           FROM evidence.document_revision WHERE document_id = $1 AND revision = 3`,
        [work],
      );
      await writer.query("UPDATE evidence.document SET current_revision = 4 WHERE id = $1", [work]);
      await expect(mark(4)).rejects.toMatchObject({ code: "ZD409" });
      expect(await mark(3)).toBe(3);
      await writer.query("COMMIT");
      expect(await mark(4)).toBe(4);
      expect(await stored()).toEqual([{ revision: 4 }]);
    } finally {
      // Without effect after the commit; a failed step leaves nothing open.
      await writer.query("ROLLBACK");
      writer.release();
    }
  });
});
