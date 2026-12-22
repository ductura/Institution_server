import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";
import {
  inOneTransaction,
  insertWorld,
  newWorld,
  removeWorld,
  useLabels,
} from "./work-ref-fixture.ts";

// ARH-S8c-3b: a student opens a work for the first time while the teacher turns teams on for the
// same assignment. Both take the lock of anonymous grading and the row of the assignment, and both
// must take them in the same order, or PostgreSQL ends one of them with 40P01. The test calls the
// two real functions on two connections and holds each at the point between its two locks, in both
// orders, with the labels on and off: the locks are the same whether or not a label is used.
// Every institution, person, course and token is random and synthetic.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(ADMIN_URL, "this test deletes the rows it wrote");
const APP_URL = process.env.APP_DATABASE_URL ?? "";

const world = newWorld();
const { institution, course, teacher, student } = world;
const CASES = [true, false].map((labels) => ({
  labels,
  openingFirst: world.scene("opening-first").assignment,
  settingFirst: world.scene("setting-first").assignment,
}));
const assignments = CASES.flatMap(({ openingFirst, settingFirst }) => [openingFirst, settingFirst]);

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 3 });
const app = new pg.Pool({ connectionString: APP_URL, max: 2 });

const pidOf = async (client: pg.PoolClient) =>
  (await client.query<{ pid: number }>("SELECT pg_catalog.pg_backend_pid() AS pid")).rows[0]!.pid;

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

/** Runs one statement in its own transaction and answers its first column, or the SQLSTATE. */
async function answerOf(client: pg.PoolClient, sql: string, assignment: string): Promise<string> {
  try {
    const { rows } = await client.query<{ answer: string }>(sql, [assignment]);
    await client.query("COMMIT");
    return rows[0]?.answer ?? "no row";
  } catch (error) {
    await client.query("ROLLBACK");
    return (error as { code?: string }).code ?? "no code";
  }
}

const open = (client: pg.PoolClient, assignment: string) =>
  answerOf(
    client,
    "SELECT outcome AS answer FROM app.open_student_work($1::uuid, true)",
    assignment,
  );

const turnTeamsOn = (client: pg.PoolClient, assignment: string) =>
  answerOf(
    client,
    `SELECT 'set' AS answer FROM app.set_assignment_team_setting(
       $1::uuid, true, 2, 4, 'student_choice', 'separate_parts')`,
    assignment,
  );

type Both = {
  /** The student's connection, with its transaction begun. */
  readonly working: pg.PoolClient;
  /** The teacher's connection, with its transaction begun. */
  readonly teaching: pg.PoolClient;
  /** Holds the first of the two at the chosen point until it is rolled back. */
  readonly gate: pg.PoolClient;
};

async function withBoth<T>(run: (both: Both) => Promise<T>): Promise<T> {
  const gate = await admin.connect();
  const working = await app.connect();
  const teaching = await app.connect();
  try {
    await gate.query("BEGIN");
    for (const [client, { token }] of [
      [working, student],
      [teaching, teacher],
    ] as const) {
      await client.query("BEGIN");
      await client.query("SELECT pg_catalog.set_config('app.session_token', $1, true)", [token]);
    }
    return await run({ working, teaching, gate });
  } finally {
    for (const client of [gate, working, teaching]) {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  }
}

const teamsOf = async (assignment: string) =>
  (
    await admin.query<{ enabled: boolean }>(
      `SELECT enabled FROM institution.assignment_team_setting WHERE assignment_id = $1`,
      [assignment],
    )
  ).rows.map(({ enabled }) => enabled);

const worksOf = async (assignment: string) =>
  (
    await admin.query<{ works: number }>(
      `SELECT count(*)::int AS works FROM evidence.document d
         JOIN evidence.project p ON p.id = d.project_id WHERE p.assignment_id = $1`,
      [assignment],
    )
  ).rows[0]!.works;

beforeAll(async () => {
  await insertWorld(admin, world, []);
  await inOneTransaction(admin, async (client) => {
    await client.query("SET CONSTRAINTS ALL DEFERRED");
    await client.query(
      "INSERT INTO identity.student_affiliation (user_id, institution_id) VALUES ($1, $2)",
      [student.id, institution],
    );
    await client.query(
      "INSERT INTO evidence.domain (institution_id, region) VALUES ($1, 'eu-test-1')",
      [institution],
    );
    for (const assignment of assignments) {
      await client.query(
        `INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
         VALUES ($1, $2, $3, 1, $4)`,
        [assignment, course, institution, teacher.id],
      );
      await client.query(
        `INSERT INTO institution.assignment_version
           (assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
            ai_purposes, evidence_profile, import_allowed, created_by)
         VALUES ($1, 1, 'Izmišljeni zadatak', 'Izmišljeno.', 'essay', now() - interval '1 day',
                 now() + interval '7 days', 'partially_allowed', ARRAY[]::text[], 'extended', false, $2)`,
        [assignment, teacher.id],
      );
      await client.query(
        `INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
         VALUES ($1, 1, $2, $3)`,
        [assignment, student.id, institution],
      );
    }
  });
});

afterAll(async () => {
  await useLabels(admin, false);
  await removeWorld(
    admin,
    world,
    assignments.map((assignment) => ({ assignment, document: "" })),
  );
  await Promise.all([admin.end(), app.end()]);
});

describe.each(CASES)("opening a work and turning teams on, labels $labels", (race) => {
  beforeAll(() => useLabels(admin, race.labels));

  it("both succeed when the work is opened first", async () => {
    const assignment = race.openingFirst;
    const answers = await withBoth(async ({ working, teaching, gate }) => {
      // An uncommitted project of the same student holds the opening in the unique index: it already
      // has its locks on the assignment and has not written the work yet.
      await gate.query("SET LOCAL session_replication_role = replica");
      await gate.query(
        "INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES ($1, $2, $3, $4)",
        [randomUUID(), institution, assignment, student.id],
      );
      const workingPid = await pidOf(working);
      const teachingPid = await pidOf(teaching);
      const opened = open(working, assignment);
      await waitUntilBlocked(workingPid);
      const set = turnTeamsOn(teaching, assignment);
      await waitUntilBlocked(teachingPid);
      await gate.query("ROLLBACK");
      return Promise.all([opened, set]);
    });
    expect(answers).toEqual(["opened", "set"]);
    expect(await worksOf(assignment)).toBe(1);
    expect(await teamsOf(assignment)).toEqual([true]);
  });

  it("both succeed when teams are turned on first", async () => {
    const assignment = race.settingFirst;
    const answers = await withBoth(async ({ working, teaching, gate }) => {
      await gate.query("SELECT 1 FROM institution.assignment WHERE id = $1 FOR UPDATE", [
        assignment,
      ]);
      const workingPid = await pidOf(working);
      const teachingPid = await pidOf(teaching);
      const set = turnTeamsOn(teaching, assignment);
      await waitUntilBlocked(teachingPid);
      const opened = open(working, assignment);
      await waitUntilBlocked(workingPid);
      await gate.query("ROLLBACK");
      return Promise.all([opened, set]);
    });
    expect(answers).toEqual(["opened", "set"]);
    expect(await worksOf(assignment)).toBe(1);
    expect(await teamsOf(assignment)).toEqual([true]);
  });
});
