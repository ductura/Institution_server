import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor } from "../index.ts";

import { createStudentTaskPlanPort } from "./index.ts";

// PLAN-MENTORSTVO: a plan of steps is written from the relation as it is when it
// is written. pgTAP runs in one transaction and cannot hold two open, so here
// real connections race, for a course assignment and for a mentored work: the
// write waits for another of the same student, or for the end of the relation,
// and the relation ends meanwhile. It then answers not_found and writes nothing.
// Two first writes at once are one write and one conflict.
// Loopback only; random synthetic rows, removed afterwards. Every person,
// course and faculty here is invented.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(ADMIN_URL).hostname))
  throw new Error("The plan race test runs only against a loopback database (DATABASE_URL).");
const suffix = randomBytes(5).toString("hex");
// The login exists only while this file runs.
const login = `it_plan_race_${suffix}`;
const password = randomBytes(24).toString("hex");
const appUrl = new URL(ADMIN_URL);
appUrl.username = login;
appUrl.password = password;
const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 3 });
const app = new pg.Pool({ connectionString: appUrl.href, max: 3, application_name: login });
const port = createStudentTaskPlanPort(createWithActor(app));

const faculty = randomUUID();
const course = randomUUID();
const teacher = { id: randomUUID(), token: randomBytes(32).toString("base64url") };
const steps = [{ id: "s1", text: "Izmišljeni korak", done: false }];
const run = (sql: string, ...values: unknown[]) => admin.query(sql, values);

type Work = { student: { id: string; token: string }; assignment: string; mentorship: string };
const END = {
  course: `UPDATE institution.course_member SET member_to = clock_timestamp()
    WHERE course_id = $1 AND user_id = $2 AND member_to IS NULL`,
  mentorship: `UPDATE institution.mentorship SET ended_at = clock_timestamp()
    WHERE id = $1 AND student_id = $2 AND ended_at IS NULL`,
};
type Kind = keyof typeof END;
const endOf = (kind: Kind, work: Work): [string, unknown[]] => [
  END[kind],
  [kind === "course" ? course : work.mentorship, work.student.id],
];

async function account(person: { id: string; token: string }) {
  await run(
    `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
     VALUES ($1, $2, 'https://issuer.example', $3, $4)`,
    person.id,
    faculty,
    person.id,
    `${person.id}@plan-race.example`,
  );
  await run(
    "INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at) VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now()+interval '1 hour')",
    person.token,
    person.id,
    faculty,
  );
}

/** A new student with one assignment, of the course or of a mentorship. */
async function workOf(kind: Kind): Promise<Work> {
  const work = {
    student: { id: randomUUID(), token: randomBytes(32).toString("base64url") },
    assignment: randomUUID(),
    mentorship: randomUUID(),
  };
  await account(work.student);
  if (kind === "course")
    await run(
      "INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES ($1, $2, $3, 'student')",
      course,
      faculty,
      work.student.id,
    );
  else
    await run(
      "INSERT INTO institution.mentorship (id, institution_id, mentor_id, student_id, work_type) VALUES ($1, $2, $3, $4, 'master_thesis')",
      work.mentorship,
      faculty,
      teacher.id,
      work.student.id,
    );
  // One statement: an assignment and its current version refer to each other.
  await run(
    `WITH created AS (
       INSERT INTO institution.assignment (id, course_id, mentorship_id, institution_id, current_version, created_by)
       VALUES ($1, $2, $3, $4, 1, $5))
     INSERT INTO institution.assignment_version
       (assignment_id, institution_id, version_no, title, instructions, work_type, opens_at, due_at,
        ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
     VALUES ($1, $4, 1, 'Izmisljeni zadatak', 'Izmisljene upute.', $6, now() - interval '1 day',
             now() + interval '9 days', 'partially_allowed', ARRAY[]::text[], 'basic', false, $5)`,
    work.assignment,
    kind === "course" ? course : null,
    kind === "course" ? null : work.mentorship,
    faculty,
    teacher.id,
    kind === "course" ? "essay" : "master_thesis",
  );
  return work;
}

const write = (work: Work, version = "0") =>
  port.write(work.student.token, work.assignment, version, steps);

async function versionOf(work: Work): Promise<string | null> {
  const { rows } = await admin.query<{ version: string }>(
    "SELECT state_version::text AS version FROM institution.student_task_plan WHERE assignment_id = $1 AND student_id = $2",
    [work.assignment, work.student.id],
  );
  return rows[0]?.version ?? null;
}

async function waitForBlocked() {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const { rows } = await admin.query<{ blocked: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_stat_activity a WHERE a.application_name = $1
         AND cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0) AS blocked`,
      [login],
    );
    if (rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("The write did not wait for the open transaction.");
}

/** The outcome of a write that waits for a held statement, with what happens meanwhile. */
async function whileHeld(
  [sql, values]: [string, unknown[]],
  start: () => ReturnType<typeof write>,
  meanwhile?: () => Promise<unknown>,
) {
  const holding = await admin.connect();
  try {
    await holding.query("BEGIN");
    expect((await holding.query(sql, values)).rowCount).toBe(1);
    const outcome = start();
    try {
      await waitForBlocked();
      await meanwhile?.();
    } finally {
      await holding.query("COMMIT");
    }
    return await outcome;
  } finally {
    holding.release();
  }
}

// What another write of the same student holds before there is a row, and once there is one.
const holdFirst = (work: Work): [string, unknown[]] => [
  "SELECT pg_advisory_xact_lock(hashtextextended($1::text || $2::text, 0))",
  [work.student.id, work.assignment],
];
const holdRow = (work: Work): [string, unknown[]] => [
  "SELECT 1 FROM institution.student_task_plan WHERE student_id = $1 AND assignment_id = $2 FOR UPDATE",
  [work.student.id, work.assignment],
];

beforeAll(async () => {
  const role = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_app', $1::text, $2::text) AS ddl",
    [login, password],
  );
  await admin.query(role.rows[0]!.ddl);
  await run(
    "INSERT INTO identity.institution (id, slug) VALUES ($1, $2)",
    faculty,
    `plan-race-${suffix}`,
  );
  await run(
    "INSERT INTO institution.institution_settings (institution_id, display_name) VALUES ($1, 'Izmisljeni fakultet plana')",
    faculty,
  );
  await account(teacher);
  await run(
    "INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at) VALUES ($1, $2, 'teacher', now())",
    faculty,
    teacher.id,
  );
  await run(
    `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
     VALUES ($1, $2, 'Izmisljeni kolegij plana', '2026/2027', 'partially_allowed', $3)`,
    course,
    faculty,
    teacher.id,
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
          AND c.table_schema IN ('institution', 'identity', 'audit')`,
    );
    for (const { name } of tables.rows)
      await cleaner.query(`DELETE FROM ${name} WHERE institution_id = $1`, [faculty]);
    await cleaner.query("DELETE FROM identity.institution WHERE id = $1", [faculty]);
    await cleaner.query("COMMIT");
    const drop = await cleaner.query<{ ddl: string }>(
      "SELECT format('DROP ROLE IF EXISTS %I', $1::text) AS ddl",
      [login],
    );
    await cleaner.query(drop.rows[0]!.ddl);
  } finally {
    cleaner.release();
    await admin.end();
  }
});

describe.each(["course", "mentorship"] as const)("a plan of a %s assignment", (kind) => {
  it("is not written when the relation ends while the first write waits", async () => {
    const work = await workOf(kind);
    const [sql, values] = endOf(kind, work);
    const end = () => admin.query(sql, values);
    expect(await whileHeld(holdFirst(work), () => write(work), end)).toEqual({
      status: "not_found",
    });
    expect(await versionOf(work)).toBeNull();
  });

  it("stays as it was when the relation ends while a later write waits for the row", async () => {
    const work = await workOf(kind);
    expect((await write(work)).status).toBe("ok");
    const [sql, values] = endOf(kind, work);
    const end = () => admin.query(sql, values);
    expect(await whileHeld(holdRow(work), () => write(work, "1"), end)).toEqual({
      status: "not_found",
    });
    expect(await versionOf(work)).toBe("1");
  });

  it("waits for an end of the relation not yet committed, and is not written", async () => {
    const work = await workOf(kind);
    expect(await whileHeld(endOf(kind, work), () => write(work))).toEqual({ status: "not_found" });
    expect(await versionOf(work)).toBeNull();
  });

  it("waits and is written while the relation lasts", async () => {
    const work = await workOf(kind);
    expect((await whileHeld(holdFirst(work), () => write(work))).status).toBe("ok");
    expect(await versionOf(work)).toBe("1");
  });

  it("is one write and one conflict when two first writes come at once", async () => {
    const work = await workOf(kind);
    const outcomes = await Promise.all([write(work), write(work)]);
    expect(outcomes.map(({ status }) => status).sort()).toEqual(["conflict", "ok"]);
    expect(await versionOf(work)).toBe("1");
  });
});
