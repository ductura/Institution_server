import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor } from "../index.ts";

// The team setting of an assignment, its anonymous grading and its round of
// peer review exclude or check each other under one lock. pgTAP runs in one
// transaction and cannot hold two open, so here real connections race: the
// other setting holds that lock and stands before its own insert, the team
// setting comes meanwhile, and both end without a deadlock. Anonymous
// grading is refused both while a change of a team is open and after it.
// Loopback only; random synthetic rows, removed afterwards. Every person,
// course and faculty here is invented.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(ADMIN_URL).hostname))
  throw new Error(
    "The team setting race test runs only against a loopback database (DATABASE_URL).",
  );
const suffix = randomBytes(5).toString("hex");
// The login exists only while this file runs.
const login = `it_team_setting_race_${suffix}`;
const password = randomBytes(24).toString("hex");
const appUrl = new URL(ADMIN_URL);
appUrl.username = login;
appUrl.password = password;
const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
const app = new pg.Pool({ connectionString: appUrl.href, max: 3, application_name: login });
const withActor = createWithActor(app);

const faculty = randomUUID();
const course = randomUUID();
const teacher = { id: randomUUID(), token: randomBytes(32).toString("base64url") };
const student = { id: randomUUID(), subject: `student-${suffix}` };
const assignments = { grading: randomUUID(), review: randomUUID(), team: randomUUID() };

async function waitForBlocked(pattern: string, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await admin.query<{ blocked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_stat_activity a
          WHERE a.application_name = $1 AND a.state = 'active' AND a.query ILIKE $2
            AND cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0
       ) AS blocked`,
      [login, pattern],
    );
    if (result.rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`No ${pattern} call reached PostgreSQL and waited on the open transaction.`);
}

const outcomeOf = (sql: string, values: unknown[]) =>
  withActor(teacher.token, (tx) => tx.query(sql, values)).then(
    () => "committed",
    (error: { code?: string; message?: string }) => `${error.code} ${error.message}`,
  );

beforeAll(async () => {
  const role = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_app', $1::text, $2::text) AS ddl",
    [login, password],
  );
  await admin.query(role.rows[0]!.ddl);
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    faculty,
    `team-setting-${suffix}`,
  ]);
  await admin.query(
    "INSERT INTO institution.institution_settings (institution_id, display_name) VALUES ($1, 'Izmisljeni fakultet postavke')",
    [faculty],
  );
  await admin.query(
    `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
     VALUES ($1, $2, 'https://issuer.example', $3, $4)`,
    [teacher.id, faculty, suffix, `${suffix}@team-setting.example`],
  );
  await admin.query(
    "INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at) VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now()+interval '1 hour')",
    [teacher.token, teacher.id, faculty],
  );
  await admin.query(
    "INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at) VALUES ($1, $2, 'teacher', now())",
    [faculty, teacher.id],
  );
  await admin.query(
    `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
     VALUES ($1, $2, 'Izmisljeni kolegij postavke', '2026/2027', 'partially_allowed', $3)`,
    [course, faculty, teacher.id],
  );
  await admin.query(
    "INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES ($1, $2, $3, 'teacher')",
    [course, faculty, teacher.id],
  );
  await admin.query(
    `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
     VALUES ($1, $2, 'https://issuer.example', $3, $4)`,
    [student.id, faculty, student.subject, `${student.subject}@team-setting.example`],
  );
  await admin.query(
    "INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES ($1, $2, $3, 'student')",
    [course, faculty, student.id],
  );
  // One statement each: an assignment and its current version refer to each other.
  for (const id of Object.values(assignments))
    await admin.query(
      `WITH created AS (
         INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
         VALUES ($1, $2, $3, 1, $4))
       INSERT INTO institution.assignment_version
         (assignment_id, institution_id, version_no, title, instructions, work_type, opens_at, due_at,
          ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
       VALUES ($1, $3, 1, 'Izmisljeni zadatak', 'Izmisljene upute.', 'essay', now() - interval '1 day',
               now() + interval '1 day', 'partially_allowed', ARRAY[]::text[], 'basic', false, $4)`,
      [id, course, faculty, teacher.id],
    );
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
          AND c.table_schema IN ('institution', 'identity', 'evidence', 'audit', 'collaboration')`,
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

describe("the team setting racing another setting of the assignment, real connections", () => {
  it.each([
    {
      call: "set_anonymous_grading",
      assignment: assignments.grading,
      sql: "SELECT collaboration.set_anonymous_grading($1, true)",
      // Read after the lock and before the insert.
      stop: "institution.peer_review_round",
      // An anonymously graded assignment has no teams.
      teams: "ZD409 anonymous grading",
    },
    {
      call: "set_peer_review_round_v2",
      assignment: assignments.review,
      sql: `SELECT 1 FROM app.set_peer_review_round_v2($1, now(), now() + interval '1 day', 1,
              '[{"key": "structure", "label": "Struktura"}]'::jsonb, false)`,
      stop: "collaboration.anonymous_grading_event",
      teams: "committed",
    },
  ])(
    "$call and the team setting end without a deadlock",
    async ({ call, assignment, sql, stop, teams }) => {
      const holding = await admin.connect();
      let outcomes: Promise<string>[];
      try {
        await holding.query("BEGIN");
        await holding.query(`LOCK TABLE ${stop} IN ACCESS EXCLUSIVE MODE`);
        try {
          const other = outcomeOf(sql, [assignment]);
          await waitForBlocked(`%${call}%`);
          const setting = outcomeOf(
            "SELECT 1 FROM app.set_assignment_team_setting($1, true, 2, 4, 'student_choice', 'separate_parts')",
            [assignment],
          );
          await waitForBlocked("%set_assignment_team_setting%");
          outcomes = [other, setting];
        } finally {
          await holding.query("COMMIT");
        }
      } finally {
        holding.release();
      }
      expect(await Promise.all(outcomes)).toEqual(["committed", teams]);
    },
  );

  it("anonymous grading is refused while a member joins and teams turn off, and after both", async () => {
    const teamSetting =
      "SELECT 1 FROM app.set_assignment_team_setting($1, $2, 2, 4, 'student_choice', 'separate_parts')";
    const anonymousGrading = "SELECT collaboration.set_anonymous_grading($1, true)";
    expect(await outcomeOf(teamSetting, [assignments.team, true])).toBe("committed");
    const team = await withActor(teacher.token, (tx) =>
      tx.query<{ id: string }>("SELECT app.teacher_create_team($1)::text AS id", [
        assignments.team,
      ]),
    );
    const holding = await admin.connect();
    let outcomes: Promise<string>[];
    try {
      await holding.query("BEGIN");
      await holding.query(
        "LOCK TABLE institution.work_team_member_event IN SHARE ROW EXCLUSIVE MODE",
      );
      try {
        const member = outcomeOf("SELECT 1 FROM app.teacher_team_member($1, $2, $3, 'add')", [
          assignments.team,
          team.rows[0]!.id,
          student.id,
        ]);
        await waitForBlocked("%teacher_team_member%");
        const off = outcomeOf(teamSetting, [assignments.team, false]);
        await waitForBlocked("%set_assignment_team_setting%");
        // The committed setting is still on, so this one has nothing to wait for.
        expect(await outcomeOf(anonymousGrading, [assignments.team])).toBe("ZD409 teams");
        outcomes = [member, off];
      } finally {
        await holding.query("COMMIT");
      }
    } finally {
      holding.release();
    }
    expect(await Promise.all(outcomes)).toEqual(["committed", "committed"]);
    // Teams are off by now, and the team still holds.
    expect(await outcomeOf(anonymousGrading, [assignments.team])).toBe("ZD409 teams");
  });
});
