import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor } from "./with-actor.ts";

// ARH-S8e: a teacher's decision is answered from the relation as it is when the
// decision is written. pgTAP runs in one transaction and cannot hold two open,
// so here real connections race, for each of the six functions: (a) the decision
// waits for the row it locks first and the caller's membership ends while it
// waits; (b) the decision runs while the end of the membership is not
// committed. Both are refused and write nothing, with the answer of a call made
// after the end (ZD404 for a milestone, ZD403 for a deadline), and the same
// decision of a teacher who is still on the course goes through. (c) What the
// membership reaches narrows while the decision waits for it: refused as well.
// One more race covers a mentorship that passes to another mentor, and one of
// three transactions, a handover of the course among them, ends without a
// deadlock.
// Loopback only; random synthetic rows, removed afterwards. Every person,
// course and faculty here is invented.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(ADMIN_URL).hostname))
  throw new Error("The decision race test runs only against a loopback database (DATABASE_URL).");
const suffix = randomBytes(5).toString("hex");
// The login exists only while this file runs.
const login = `it_decision_race_${suffix}`;
const password = randomBytes(24).toString("hex");
const appUrl = new URL(ADMIN_URL);
appUrl.username = login;
appUrl.password = password;
const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 3 });
const app = new pg.Pool({ connectionString: appUrl.href, max: 3, application_name: login });
const withActor = createWithActor(app);

const faculty = randomUUID();
const course = randomUUID();
const assignment = randomUUID();
const mentorship = randomUUID();
const thesis = randomUUID();
const team = randomUUID();
const document = `doc-${suffix}`;
const milestones = { approve: randomUUID(), revise: randomUUID() };
const requests = { decline: randomUUID(), approve: randomUUID() };

type Person = { id: string; token: string };
const people: Person[] = [];
function person(): Person {
  const created = { id: randomUUID(), token: randomBytes(32).toString("base64url") };
  people.push(created);
  return created;
}
const staying = person();
const mentor = person();
const nextMentor = person();
const holder = person();
const taking = person();
const administrator = person();
const student = person();
const mate = person();

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const HOLD_ASSIGNMENT = "SELECT 1 FROM institution.assignment WHERE id = $1 FOR UPDATE";
const HOLD_MILESTONE = "SELECT 1 FROM institution.work_milestone WHERE id = $1 FOR UPDATE";
const HOLD_REQUEST = "SELECT 1 FROM institution.deadline_request WHERE id = $1 FOR UPDATE";
const DECIDE = "SELECT 1 FROM institution.decide_deadline_request($1, $2, $3, $4, NULL)";
const EXTEND = "SELECT 1 FROM institution.extend_assignment_deadline($1, $2, $3, 'justified')";

// What each decision waits for first, the decision, and a teacher for each race.
const decisions = [
  {
    name: "approve_work_milestone",
    hold: [HOLD_MILESTONE, milestones.approve],
    sql: "SELECT 1 FROM app.approve_work_milestone($1, $2, NULL)",
    values: [document, milestones.approve],
  },
  {
    name: "request_work_milestone_revision",
    hold: [HOLD_MILESTONE, milestones.revise],
    sql: "SELECT 1 FROM app.request_work_milestone_revision($1, $2, 'Dopuni uvod.', NULL)",
    values: [document, milestones.revise],
  },
  {
    name: "extend_assignment_deadline",
    hold: [HOLD_ASSIGNMENT, assignment],
    sql: EXTEND,
    values: [assignment, student.id, inDays(3)],
  },
  {
    name: "grant_late_submission_exception",
    hold: [HOLD_ASSIGNMENT, assignment],
    sql: "SELECT 1 FROM institution.grant_late_submission_exception($1, $2, $3, 'justified')",
    values: [assignment, student.id, inDays(5)],
  },
  {
    name: "decide_deadline_request (decline)",
    hold: [HOLD_REQUEST, requests.decline],
    sql: DECIDE,
    values: [assignment, requests.decline, "decline", null],
  },
  {
    name: "decide_deadline_request (approve)",
    hold: [HOLD_REQUEST, requests.approve],
    sql: DECIDE,
    values: [assignment, requests.approve, "approve", "justified"],
  },
  {
    name: "grant_team_deadline",
    hold: [HOLD_ASSIGNMENT, assignment],
    sql: "SELECT 1 FROM institution.grant_team_deadline($1, $2, 'extension', $3, 'justified')",
    values: [assignment, team, inDays(4)],
  },
].map((decision) => ({
  ...decision,
  refusal: decision.hold[0] === HOLD_MILESTONE ? "ZD404 not found" : "ZD403 forbidden",
  afterWait: person(),
  uncommitted: person(),
  narrowed: person(),
}));

const END_MEMBERSHIP = `UPDATE institution.course_member SET member_to = clock_timestamp()
  WHERE course_id = $1 AND user_id = $2 AND role = 'teacher' AND member_to IS NULL`;

const REACH_FROM_NOW = `UPDATE institution.course_member SET member_from = clock_timestamp()
  WHERE course_id = $1 AND user_id = $2 AND role = 'teacher' AND member_to IS NULL`;
const HAND_OVER = "SELECT institution.hand_over_course($1, $2, $3)";

async function waitForBlocked(pattern = "%", timeoutMs = 5_000) {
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
  throw new Error("The decision did not wait for the open transaction.");
}

const outcomeOf = (actor: Person, sql: string, values: unknown[]) =>
  withActor(actor.token, (tx) => tx.query(sql, values)).then(
    () => "committed",
    (error: { code?: string; message?: string }) => `${error.code} ${error.message}`,
  );

/** The outcome of a decision that waits for a held statement, with what happens meanwhile. */
async function whileHeld(
  [holdSql, holdValues]: [string, unknown[]],
  decide: () => Promise<string>,
  meanwhile?: () => Promise<unknown>,
) {
  const holding = await admin.connect();
  let outcome: Promise<string>;
  try {
    await holding.query("BEGIN");
    expect((await holding.query(holdSql, holdValues)).rowCount).toBe(1);
    outcome = decide();
    try {
      await waitForBlocked();
      await meanwhile?.();
    } finally {
      await holding.query("COMMIT");
    }
  } finally {
    holding.release();
  }
  return outcome;
}

const WRITTEN = [
  "institution.work_milestone_progress",
  "institution.work_milestone_event",
  "institution.deadline_extension",
  "institution.late_submission_exception",
  "audit.late_submission_exception_event",
  "institution.deadline_request",
  "institution.team_deadline_grant",
];
async function written() {
  const rows: Record<string, unknown> = {};
  for (const table of WRITTEN)
    rows[table] = (
      await admin.query(
        `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text), '[]') AS found FROM ${table} t WHERE institution_id = $1`,
        [faculty],
      )
    ).rows[0].found;
  return rows;
}

const run = (sql: string, ...values: unknown[]) => admin.query(sql, values);

beforeAll(async () => {
  const role = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_app', $1::text, $2::text) AS ddl",
    [login, password],
  );
  await admin.query(role.rows[0]!.ddl);
  await run(
    "INSERT INTO identity.institution (id, slug) VALUES ($1, $2)",
    faculty,
    `decision-race-${suffix}`,
  );
  await run(
    "INSERT INTO institution.institution_settings (institution_id, display_name) VALUES ($1, 'Izmisljeni fakultet odluke')",
    faculty,
  );
  for (const [index, { id, token }] of people.entries()) {
    await run(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, 'https://issuer.example', $3, $4)`,
      id,
      faculty,
      `${suffix}-${index}`,
      `${suffix}-${index}@decision-race.example`,
    );
    await run(
      "INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at) VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now()+interval '1 hour')",
      token,
      id,
      faculty,
    );
  }
  const students = [student, mate];
  const teachers = people.filter((one) => !students.includes(one) && one !== administrator);
  for (const { id } of teachers)
    await run(
      "INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at) VALUES ($1, $2, 'teacher', now())",
      faculty,
      id,
    );
  await run(
    `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
     VALUES ($1, $2, 'Izmisljeni kolegij odluke', '2026/2027', 'partially_allowed', $3)`,
    course,
    faculty,
    staying.id,
  );
  await run(
    "INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by) VALUES ($1, $2, $3, $3)",
    course,
    faculty,
    holder.id,
  );
  await run(
    "SELECT institution.appoint_institution_admin($1, $2)",
    administrator.id,
    `Zahtjev ${suffix}/2026`,
  );
  // The teachers are on the course before any work of it starts.
  for (const one of people)
    if (![mentor, nextMentor, administrator].includes(one))
      await run(
        "INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES ($1, $2, $3, $4)",
        course,
        faculty,
        one.id,
        students.includes(one) ? "student" : "teacher",
      );
  await run(
    "INSERT INTO institution.mentorship (id, institution_id, mentor_id, student_id, work_type) VALUES ($1, $2, $3, $4, 'master_thesis')",
    mentorship,
    faculty,
    mentor.id,
    student.id,
  );
  // One statement each: an assignment and its current version refer to each other.
  for (const [id, courseId, mentorshipId, type] of [
    [assignment, course, null, "essay"],
    [thesis, null, mentorship, "master_thesis"],
  ])
    await run(
      `WITH created AS (
         INSERT INTO institution.assignment (id, course_id, mentorship_id, institution_id, current_version, created_by)
         VALUES ($1, $2, $3, $4, 1, $5))
       INSERT INTO institution.assignment_version
         (assignment_id, institution_id, version_no, title, instructions, work_type, opens_at, due_at,
          ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
       VALUES ($1, $4, 1, 'Izmisljeni zadatak', 'Izmisljene upute.', $6, now() - interval '1 day',
               now() + interval '1 day', 'partially_allowed', ARRAY[]::text[], 'basic', false, $5)`,
      id,
      courseId,
      mentorshipId,
      faculty,
      staying.id,
      type,
    );
  await run(
    "INSERT INTO evidence.domain (institution_id, region) VALUES ($1, 'eu-central-1')",
    faculty,
  );
  await run(
    `WITH text AS (SELECT encode(sha256(convert_to('Prvi odlomak.', 'UTF8')), 'hex') AS hash),
     project AS (INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
                 VALUES ($1, $2, $3, $4)),
     document AS (INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
                  SELECT $1, $2, $1, $4, hash FROM text)
     INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
     SELECT $1, $2, 0, $4, hash FROM text`,
    document,
    faculty,
    assignment,
    student.id,
  );
  for (const [index, id] of Object.values(milestones).entries()) {
    await run(
      "INSERT INTO institution.work_milestone (id, institution_id, assignment_id, position, title) VALUES ($1, $2, $3, $4, 'Izmisljena etapa')",
      id,
      faculty,
      assignment,
      index + 1,
    );
    await run(
      `INSERT INTO institution.work_milestone_progress
         (institution_id, document_id, milestone_id, state, submitted_revision, submitted_at)
       VALUES ($1, $2, $3, 'submitted', 0, now())`,
      faculty,
      document,
      id,
    );
  }
  for (const [id, kind, days] of [
    [requests.decline, "extension", 6],
    [requests.approve, "late_exception", 8],
  ] as const)
    await run(
      `INSERT INTO institution.deadline_request (id, institution_id, assignment_id, student_id, kind, proposed_at, reason)
       VALUES ($1, $2, $3, $4, $5, $6, 'Izmisljeni razlog')`,
      id,
      faculty,
      assignment,
      student.id,
      kind,
      inDays(days),
    );
  await run(
    `INSERT INTO institution.assignment_team_setting
       (institution_id, assignment_id, enabled, min_size, max_size, formation, set_by)
     VALUES ($1, $2, true, 2, 4, 'student_choice', $3)`,
    faculty,
    assignment,
    staying.id,
  );
  await run(
    "INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by) VALUES ($1, $2, $3, $4)",
    team,
    faculty,
    assignment,
    staying.id,
  );
  for (const { id } of students)
    await run(
      `INSERT INTO institution.work_team_member_event
         (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
       VALUES ($1, $2, $3, $4, 'join', $5, 'teacher')`,
      faculty,
      assignment,
      team,
      id,
      staying.id,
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
          AND c.table_schema IN ('institution', 'identity', 'evidence', 'audit')`,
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

describe("a teacher's decision racing the end of the relation, real connections", () => {
  it.each(decisions)(
    "$name is refused when the membership ends while it waits, writing nothing",
    async ({ hold, sql, values, afterWait, refusal }) => {
      const before = await written();
      const outcome = await whileHeld(
        [hold[0]!, [hold[1]]],
        () => outcomeOf(afterWait, sql, values),
        () => run(END_MEMBERSHIP, course, afterWait.id),
      );
      expect(outcome).toBe(refusal);
      expect(await written()).toEqual(before);
    },
  );

  it.each(decisions)(
    "$name waits for an uncommitted end of the membership and is then refused, writing nothing",
    async ({ sql, values, uncommitted, refusal }) => {
      const before = await written();
      const outcome = await whileHeld([END_MEMBERSHIP, [course, uncommitted.id]], () =>
        outcomeOf(uncommitted, sql, values),
      );
      expect(outcome).toBe(refusal);
      expect(await written()).toEqual(before);
    },
  );

  it.each(decisions)(
    "$name is refused when the membership it waits for no longer reaches the work, writing nothing",
    async ({ sql, values, narrowed, refusal }) => {
      const before = await written();
      // As a teacher who joined after the student's work was started.
      const outcome = await whileHeld([REACH_FROM_NOW, [course, narrowed.id]], () =>
        outcomeOf(narrowed, sql, values),
      );
      expect(outcome).toBe(refusal);
      expect(await written()).toEqual(before);
    },
  );

  // The other action locks the assignment and then the rows of its own teacher,
  // who takes the course over from the one who approves the request.
  it("an approved request, an action that holds the assignment and a handover end without a deadlock", async () => {
    const before = await written();
    const other = await admin.connect();
    let decision: Promise<string>;
    let handover: Promise<string>;
    let otherOutcome: string;
    try {
      await other.query("BEGIN");
      await other.query(HOLD_ASSIGNMENT, [assignment]);
      decision = outcomeOf(holder, DECIDE, [assignment, requests.approve, "approve", "justified"]);
      await waitForBlocked("%decide_deadline_request%");
      handover = outcomeOf(administrator, HAND_OVER, [course, taking.id, holder.id]);
      await Promise.race([handover, waitForBlocked("%hand_over_course%")]);
      otherOutcome = await other
        .query(
          "SELECT 1 FROM institution.course_member WHERE course_id = $1 AND user_id = $2 AND member_to IS NULL FOR SHARE",
          [course, taking.id],
        )
        .then(
          () => "read",
          (error: { code?: string }) => String(error.code),
        );
      await other.query("COMMIT");
    } finally {
      other.release();
    }
    expect({ otherOutcome, handover: await handover, decision: await decision }).toEqual({
      otherOutcome: "read",
      handover: "committed",
      decision: "ZD403 forbidden",
    });
    expect(await written()).toEqual(before);
  });

  it("extend_assignment_deadline is refused when the mentorship passes to another mentor while it waits", async () => {
    const before = await written();
    const extend = (actor: Person) => outcomeOf(actor, EXTEND, [thesis, student.id, inDays(3)]);
    const outcome = await whileHeld(
      [HOLD_ASSIGNMENT, [thesis]],
      () => extend(mentor),
      () =>
        run(
          "UPDATE institution.mentorship SET mentor_id = $2 WHERE id = $1",
          mentorship,
          nextMentor.id,
        ),
    );
    expect(outcome).toBe("ZD403 forbidden");
    expect(await written()).toEqual(before);
    expect(await extend(nextMentor)).toBe("committed");
  });

  it.each(decisions)(
    "$name waits and goes through for a teacher who stays",
    async ({ hold, sql, values }) => {
      const before = await written();
      expect(await whileHeld([hold[0]!, [hold[1]]], () => outcomeOf(staying, sql, values))).toBe(
        "committed",
      );
      expect(await written()).not.toEqual(before);
    },
  );
});
