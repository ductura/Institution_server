import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor } from "../index.ts";

// ARH-SRV-7: the start of a team's shared document next to a submission of the
// same work and next to another member's start. pgTAP (442-team-document-start.sql)
// runs in one transaction and cannot hold two open, so here two real
// connections race. A member of a team requests no submission of a work of their
// own, so a request meets a start only when its author joins the team in
// between. (a) The author joins and starts while the request is open: the start
// reads it after the wait, answers not_accepting and binds nothing; the other
// member starts the document. (b) A request that was let in before the author's
// joining and start committed waits for them and is a submission of the team.
// (c) Two members who start at once open one document.
// Loopback only; random synthetic rows, removed afterwards. Every person,
// course and faculty here is invented.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const LOCAL_HOSTS = ["127.0.0.1", "localhost", "[::1]"];
if (!LOCAL_HOSTS.includes(new URL(SAFE_ADMIN_URL).hostname))
  throw new Error(
    "The team document race test runs only against a loopback database (DATABASE_URL).",
  );
const suffix = randomBytes(5).toString("hex");
// The login exists only while this file runs.
const login = `it_team_document_race_${suffix}`;
const applicationName = login;
const password = randomBytes(24).toString("hex");
const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 2 });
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
const person = () => ({ id: randomUUID(), token: randomBytes(32).toString("base64url") });
const people = {
  teacher: person(),
  requesting: person(),
  requestingPeer: person(),
  starting: person(),
  startingPeer: person(),
  first: person(),
  second: person(),
};
type Name = keyof typeof people;
const names = Object.keys(people) as Name[];
const students = names.filter((name) => name !== "teacher");
const teams: { id: string; members: [Name, Name] }[] = [
  { id: randomUUID(), members: ["requesting", "requestingPeer"] },
  { id: randomUUID(), members: ["starting", "startingPeer"] },
  { id: randomUUID(), members: ["first", "second"] },
];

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

type Opened = { outcome: string; document: string | null };
const START = `SELECT outcome, document_id AS document FROM app.open_student_work($1, true)`;
const REQUEST = `SELECT outcome FROM app.request_submission($1, 1)`;
type Call = { name: Name; sql: string; values: unknown[] };
const start = (name: Name): Call => ({ name, sql: START, values: [assignment] });
const request = (name: Name): Call => ({ name, sql: REQUEST, values: [`doc-${name}-${suffix}`] });
const join = (name: Name, team: number): Call => ({
  name,
  sql: "SELECT app.team_action($1, 'join', $2) AS outcome",
  values: [assignment, teams[team]!.id],
});
const run = ({ name, sql, values }: Call) =>
  withActor(
    people[name].token,
    async (tx) => (await tx.query(sql, values)).rows[0] as unknown as Opened,
  );

/** The second call waits for the first, which commits only then. */
async function race(
  held: Call[],
  waiting: Call,
  pattern: string,
  between: () => Promise<unknown> = async () => undefined,
): Promise<[Opened, Opened]> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let ran!: () => void;
  const answered = new Promise<void>((resolve) => {
    ran = resolve;
  });
  const first = withActor(people[held[0]!.name].token, async (tx) => {
    let row!: Opened;
    for (const { sql, values } of held)
      row = (await tx.query(sql, values)).rows[0] as unknown as Opened;
    ran();
    await gate;
    return row;
  });
  await Promise.race([answered, first]);
  let second!: Promise<Opened>;
  try {
    await between();
    second = run(waiting);
    await waitForBlocked(pattern);
  } finally {
    release();
  }
  return Promise.all([first, second]);
}

const boundOf = async (team: number) =>
  (
    await admin.query(
      `SELECT document_id AS document, holder_id AS holder FROM evidence.team_document
        WHERE team_id = $1`,
      [teams[team]!.id],
    )
  ).rows;

beforeAll(async () => {
  const role = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_app', $1::text, $2::text) AS ddl",
    [login, password],
  );
  await admin.query(role.rows[0]!.ddl);
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    faculty,
    `team-document-race-${suffix}`,
  ]);
  await admin.query(
    "INSERT INTO institution.institution_settings (institution_id, display_name) VALUES ($1, 'Izmisljeni fakultet dokument tima')",
    [faculty],
  );
  await admin.query(
    "INSERT INTO evidence.domain (institution_id, region) VALUES ($1, 'eu-central-1')",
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
  await admin.query(
    "INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at) VALUES ($1, $2, 'teacher', now())",
    [faculty, people.teacher.id],
  );
  await admin.query(
    `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
     VALUES ($1, $2, 'Izmisljeni kolegij dokument tima', '2026/2027', 'partially_allowed', $3)`,
    [course, faculty, people.teacher.id],
  );
  await admin.query(
    "INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by) VALUES ($1, $2, $3, $3)",
    [course, faculty, people.teacher.id],
  );
  for (const name of names)
    await admin.query(
      "INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES ($1, $2, $3, $4)",
      [course, faculty, people[name].id, name === "teacher" ? "teacher" : "student"],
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
  for (const name of students) {
    await admin.query(
      "INSERT INTO identity.student_affiliation (user_id, institution_id) VALUES ($1, $2)",
      [people[name].id, faculty],
    );
    await admin.query(
      `INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
       VALUES ($1, 1, $2, $3)`,
      [assignment, people[name].id, faculty],
    );
  }
  // Two works of their own, each with one revision, from before the teams.
  for (const name of ["requesting", "starting"] as const)
    await admin.query(
      `WITH text AS (SELECT encode(sha256(convert_to('Izmisljeni odlomak.', 'UTF8')), 'hex') AS hash),
       project AS (INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
                   VALUES ($1, $2, $3, $4)),
       document AS (INSERT INTO evidence.document
                      (id, institution_id, project_id, principal_id, current_revision, current_content_hash)
                    SELECT $1, $2, $1, $4, 1, hash FROM text),
       package AS (INSERT INTO evidence.package
                     (id, institution_id, evidence_domain_id, document_id, project_id, principal_id,
                      evidence_profile_id, max_payload_bytes)
                   SELECT $1, $2, d.id, $1, $1, $4, 'standard-v1', 2097152
                     FROM evidence.domain d WHERE d.institution_id = $2)
       INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
       SELECT $1, $2, r, NULLIF(r - 1, -1), $4, hash FROM text, generate_series(0, 1) r`,
      [`doc-${name}-${suffix}`, faculty, assignment, people[name].id],
    );
  await admin.query(
    `INSERT INTO institution.assignment_team_setting
       (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
     VALUES ($1, $2, true, 2, 4, 'student_choice', 'shared_document', $3)`,
    [faculty, assignment, people.teacher.id],
  );
  for (const team of teams) {
    await admin.query(
      "INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by) VALUES ($1, $2, $3, $4)",
      [team.id, faculty, assignment, people.teacher.id],
    );
    // The two authors join in their own races.
    for (const name of team.members.filter((name) => name !== "requesting" && name !== "starting"))
      await admin.query(
        `INSERT INTO institution.work_team_member_event
           (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
         VALUES ($1, $2, $3, $4, 'join', $4, 'student')`,
        [faculty, assignment, team.id, people[name].id],
      );
  }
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

describe("the start of a team's document racing a submission and another start, two real connections", () => {
  it("a start that waited for a submission request leaves that work its author's own", async () => {
    let joined: unknown;
    const [requested, started] = await race(
      [request("requesting")],
      start("requesting"),
      "%open_student_work%",
      async () => {
        joined = await run(join("requesting", 0));
      },
    );
    expect(joined).toEqual({ outcome: teams[0]!.id });
    expect(requested.outcome).toBe("requested");
    expect(started).toEqual({ outcome: "not_accepting", document: null });
    expect(await boundOf(0)).toEqual([]);

    const other = await run(start("requestingPeer"));
    expect(other.outcome).toBe("opened");
    expect(other.document).not.toBe(`doc-requesting-${suffix}`);
    expect(await boundOf(0)).toEqual([
      { document: other.document, holder: people.requestingPeer.id },
    ]);
  });

  it("a submission request that waited for the start is the team's", async () => {
    const [started, requested] = await race(
      [join("starting", 1), start("starting")],
      request("starting"),
      "%request_submission%",
    );
    const document = `doc-starting-${suffix}`;
    expect(started).toEqual({ outcome: "opened", document });
    expect(requested.outcome).toBe("requested");
    expect(await boundOf(1)).toEqual([{ document, holder: people.starting.id }]);
    const recorded = await admin.query(
      `SELECT t.team_id AS team, t.requested_by AS "requestedBy", t.member_ids AS members
         FROM evidence.team_submission_request t
         JOIN evidence.submission_request q ON q.id = t.request_id WHERE q.document_id = $1`,
      [document],
    );
    expect(recorded.rows).toEqual([
      {
        team: teams[1]!.id,
        requestedBy: people.starting.id,
        members: [people.starting.id, people.startingPeer.id].sort(),
      },
    ]);
  });

  it("two members who start at once open one document", async () => {
    const [one, two] = await race([start("first")], start("second"), "%open_student_work%");
    expect(one.outcome).toBe("opened");
    expect(two).toEqual(one);
    expect(await boundOf(2)).toEqual([{ document: one.document, holder: people.first.id }]);
    const works = await admin.query(
      "SELECT principal_id AS principal FROM evidence.project WHERE assignment_id = $1 AND principal_id = ANY ($2::uuid[])",
      [assignment, [people.first.id, people.second.id]],
    );
    expect(works.rows).toEqual([{ principal: people.first.id }]);
  });
});
