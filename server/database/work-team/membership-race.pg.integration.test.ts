import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor } from "../index.ts";

// ARH-S8a: a change of a team, the sending of a score and the preview of the
// grades of an assignment are answered from the
// caller's membership as it is when they are written. pgTAP
// (432-relation-of-actions.sql) runs in one transaction and cannot hold two
// open, so here two real connections race. (a) A change of a team waits for
// another change of the teams of the assignment, and the caller's membership
// ends while it waits: ZD404, and nothing is written. (b) A change of a team
// and (c) a score run while the end of the membership is not committed: they
// wait for it and are refused with ZD404, and nothing is written. (d) What the
// caller's membership reaches narrows while a change of a team waits for it. (e)
// The membership ends between the two reads of the preview. (f) Three
// transactions at once, one of them a handover of the course, end without a
// deadlock.
// Loopback only; random synthetic rows, removed afterwards. Every person,
// course and faculty here is invented.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(SAFE_ADMIN_URL).hostname))
  throw new Error(
    "The team change race test runs only against a loopback database (DATABASE_URL).",
  );
const suffix = randomBytes(5).toString("hex");
const applicationName = `it_team_change_race_${suffix}`;
const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 2 });
// The login exists only while this file runs.
const login = `it_team_change_race_${suffix}`;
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
const team = randomUUID();
const person = () => ({ id: randomUUID(), token: randomBytes(32).toString("base64url") });
const people = {
  holder: person(),
  waiting: person(),
  leaving: person(),
  scoring: person(),
  narrowed: person(),
  previewing: person(),
  second: person(),
  third: person(),
  administrator: person(),
  studentA: person(),
  studentB: person(),
  studentC: person(),
  studentD: person(),
};
type Name = keyof typeof people;
const teachers: Name[] = [
  "holder",
  "waiting",
  "leaving",
  "scoring",
  "narrowed",
  "previewing",
  "second",
  "third",
];
const students: Name[] = ["studentA", "studentB", "studentC", "studentD"];
const names = Object.keys(people) as Name[];

const ADD = "SELECT app.teacher_team_member($1, $2, $3, 'add')";
const SCORE = "SELECT app.lti_score_begin($1, $2)";
const PREVIEW = "SELECT app.isvu_grade_export_preview($1, $2, $3::uuid[])";
const HAND_OVER = "SELECT institution.hand_over_course($1, $2, $3)";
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

const written = async () => ({
  members: (
    await admin.query(
      "SELECT student_id AS student, action, actor_id AS actor FROM institution.work_team_member_event WHERE assignment_id = $1 ORDER BY student_id",
      [assignment],
    )
  ).rows,
  previews: Number(
    (
      await admin.query(
        "SELECT count(*) FROM institution.isvu_grade_export WHERE institution_id = $1",
        [faculty],
      )
    ).rows[0].count,
  ),
  scores: Number(
    (
      await admin.query("SELECT count(*) FROM audit.lti_score_event WHERE institution_id = $1", [
        faculty,
      ])
    ).rows[0].count,
  ),
});

beforeAll(async () => {
  const role = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_app', $1::text, $2::text) AS ddl",
    [login, password],
  );
  await admin.query(role.rows[0]!.ddl);
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    faculty,
    `team-race-${suffix}`,
  ]);
  await admin.query(
    "INSERT INTO institution.institution_settings (institution_id, display_name) VALUES ($1, 'Izmisljeni fakultet timovi')",
    [faculty],
  );
  for (const name of names) {
    await admin.query(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, 'https://issuer.example', $3, $4)`,
      [people[name].id, faculty, `${suffix}-${name}`, `${suffix}-${name}@team-race.example`],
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
     VALUES ($1, $2, 'Izmisljeni kolegij timovi', '2026/2027', 'partially_allowed', $3)`,
    [course, faculty, people.holder.id],
  );
  await admin.query("SELECT institution.appoint_institution_admin($1, $2)", [
    people.administrator.id,
    `Zahtjev ${suffix}/2026`,
  ]);
  await admin.query(
    "INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by) VALUES ($1, $2, $3, $3)",
    [course, faculty, people.holder.id],
  );
  for (const name of [...teachers, ...students])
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
    `INSERT INTO institution.assignment_team_setting
       (institution_id, assignment_id, enabled, min_size, max_size, formation, set_by)
     VALUES ($1, $2, true, 2, 4, 'student_choice', $3)`,
    [faculty, assignment, people.holder.id],
  );
  await admin.query(
    "INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by) VALUES ($1, $2, $3, $4)",
    [team, faculty, assignment, people.holder.id],
  );
  await admin.query(
    `INSERT INTO institution.lti_resource_link
       (institution_id, issuer, client_id, deployment_id, resource_link_id, assignment_id, lineitem_url, linked_by)
     VALUES ($1, 'https://lms.invalid', $2, 'dep-1', 'rl-1', $3, 'https://lms.invalid/lineitems/1', $4)`,
    [faculty, `client-${suffix}`, assignment, people.holder.id],
  );
  await admin.query(
    `INSERT INTO institution.lti_account_link (institution_id, issuer, platform_user_id, user_id)
     VALUES ($1, 'https://lms.invalid', $2, $3)`,
    [faculty, `user-${suffix}`, people.studentB.id],
  );
  await admin.query(
    `WITH text AS (SELECT encode(sha256(convert_to('Prvi odlomak.', 'UTF8')), 'hex') AS hash),
     project AS (INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
                 VALUES ($1, $2, $3, $4)),
     document AS (INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
                  SELECT $1, $2, $1, $4, hash FROM text)
     INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
     SELECT $1, $2, 0, $4, hash FROM text`,
    [`doc-${suffix}`, faculty, assignment, people.studentC.id],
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

describe("a change of a team and a score racing the end of the caller's membership, two real connections", () => {
  it("a score goes through while the membership is open", async () => {
    expect(await outcomeOf("holder", SCORE, [assignment, people.studentB.id])).toBe("committed");
    expect((await written()).scores).toBe(1);
  });

  it("answers a change that waited for another change from the membership after the wait", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let ran!: () => void;
    const started = new Promise<void>((resolve) => {
      ran = resolve;
    });
    const first = withActor(people.holder.token, async (tx) => {
      await tx.query(ADD, [assignment, team, people.studentA.id]);
      ran();
      await gate;
    });
    await Promise.race([started, first]);
    const outcome = outcomeOf("waiting", ADD, [assignment, team, people.studentB.id]);
    try {
      await waitForBlocked("%teacher_team_member%");
      expect((await admin.query(END_MEMBERSHIP, [course, people.waiting.id])).rowCount).toBe(1);
    } finally {
      release();
    }
    await first;
    expect(await outcome).toBe("ZD404 not found");
    expect((await written()).members).toEqual([
      { student: people.studentA.id, action: "join", actor: people.holder.id },
    ]);
  });

  it.each([
    { call: "teacher_team_member", name: "leaving", sql: ADD, team: true },
    { call: "lti_score_begin", name: "scoring", sql: SCORE, team: false },
  ] as const)(
    "$call waits for an uncommitted end of the membership and is then refused, writing nothing",
    async ({ call, name, sql, team: ofTeam }) => {
      const before = await written();
      const ending = await admin.connect();
      let outcome: Promise<string>;
      try {
        await ending.query("BEGIN");
        await ending.query(END_MEMBERSHIP, [course, people[name].id]);
        outcome = outcomeOf(
          name,
          sql,
          ofTeam ? [assignment, team, people.studentB.id] : [assignment, people.studentB.id],
        );
        try {
          await waitForBlocked(`%${call}%`);
        } finally {
          await ending.query("COMMIT");
        }
      } finally {
        ending.release();
      }
      expect(await outcome).toBe("ZD404 not found");
      expect(await written()).toEqual(before);
    },
  );

  it("answers a change of a team from what the membership reaches after the wait for it", async () => {
    const before = await written();
    const narrowing = await admin.connect();
    let outcome: Promise<string>;
    try {
      await narrowing.query("BEGIN");
      // As a teacher who joined after the student's work was started.
      await narrowing.query(
        "UPDATE institution.course_member SET member_from = clock_timestamp() WHERE course_id = $1 AND user_id = $2",
        [course, people.narrowed.id],
      );
      outcome = outcomeOf("narrowed", ADD, [assignment, team, people.studentC.id]);
      try {
        await waitForBlocked("%teacher_team_member%");
      } finally {
        await narrowing.query("COMMIT");
      }
    } finally {
      narrowing.release();
    }
    expect(await outcome).toBe("ZD404 not found");
    expect(await written()).toEqual(before);
  });

  it("refuses a preview of grades when the membership ends after its first read", async () => {
    const preview = [course, assignment, [people.studentC.id]];
    expect(await outcomeOf("holder", PREVIEW, preview)).toBe("committed");
    const before = await written();
    expect(before.previews).toBe(1);
    const holding = await admin.connect();
    let outcome: Promise<string>;
    try {
      await holding.query("BEGIN");
      // The course is read first; the read of the assignment waits here.
      await holding.query("LOCK TABLE institution.assignment IN ACCESS EXCLUSIVE MODE");
      outcome = outcomeOf("previewing", PREVIEW, preview);
      try {
        await waitForBlocked("%isvu_grade_export_preview%");
        expect((await admin.query(END_MEMBERSHIP, [course, people.previewing.id])).rowCount).toBe(
          1,
        );
      } finally {
        await holding.query("COMMIT");
      }
    } finally {
      holding.release();
    }
    expect(await outcome).toBe("ZD404 not found");
    expect(await written()).toEqual(before);
  });

  // The other action is one that locks the assignment and then the rows of its
  // own teacher, who takes the course over meanwhile.
  it.each([
    { call: "lti_score_begin", from: "holder", to: "second", sql: SCORE, team: false },
    { call: "teacher_team_member", from: "second", to: "third", sql: ADD, team: true },
  ] as const)(
    "$call, an action that holds the assignment and a handover end without a deadlock",
    async ({ call, from, to, sql, team: ofTeam }) => {
      const other = await admin.connect();
      let outcomes: Promise<string>[];
      let otherOutcome: string;
      try {
        await other.query("BEGIN");
        await other.query("SELECT 1 FROM institution.assignment WHERE id = $1 FOR UPDATE", [
          assignment,
        ]);
        const action = outcomeOf(
          from,
          sql,
          ofTeam ? [assignment, team, people.studentD.id] : [assignment, people.studentB.id],
        );
        // It waits for the assignment, or needs nothing of it.
        await Promise.race([action, waitForBlocked(`%${call}%`)]);
        const handover = outcomeOf("administrator", HAND_OVER, [
          course,
          people[to].id,
          people[from].id,
        ]);
        await Promise.race([handover, waitForBlocked("%hand_over_course%")]);
        outcomes = [action, handover];
        otherOutcome = await other
          .query(
            "SELECT 1 FROM institution.course_member WHERE course_id = $1 AND user_id = $2 AND member_to IS NULL FOR SHARE",
            [course, people[to].id],
          )
          .then(
            () => "read",
            (error: { code?: string }) => String(error.code),
          );
        await other.query("COMMIT");
      } finally {
        other.release();
      }
      const [action, handover] = await Promise.all(outcomes);
      expect({ otherOutcome, handover }).toEqual({ otherOutcome: "read", handover: "committed" });
      expect(["committed", "ZD404 not found"]).toContain(action);
    },
  );
});
