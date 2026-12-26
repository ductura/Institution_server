import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";

import { deferred } from "../../../test-support/deferred/index.ts";
import { createWithActor } from "../index.ts";

import { createWorkRubricAid } from "./aid.ts";

// OC-50: publication and the passage editor use separate connections. Invented rows only.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(SAFE_ADMIN_URL).hostname))
  throw new Error("The rubric race test runs only against a loopback database (DATABASE_URL).");
const suffix = randomBytes(5).toString("hex");
const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 2 });
// The login exists only while this file runs.
const login = `it_rubric_race_${suffix}`;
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

async function waitForBlocked(timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await admin.query<{ blocked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_stat_activity a
          WHERE a.application_name = $1 AND a.state = 'active'
            AND cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0
       ) AS blocked`,
      [login],
    );
    if (result.rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("The competing operation did not wait on the assignment.");
}

beforeAll(async () => {
  await admin.query(`CREATE ROLE ${login} LOGIN PASSWORD '${password}' IN ROLE ductus_app`);
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    faculty,
    `rubric-race-${suffix}`,
  ]);
  for (const [name, { id, token }] of Object.entries(people)) {
    await admin.query(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, 'https://issuer.example', $3, $4)`,
      [id, faculty, `${suffix}-${name}`, `${suffix}-${name}@rubric-race.example`],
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

const store = createWorkRubricAid(withActor);
const { token } = people.teacher;
const passages = { kind: "passages", list: ["blok-1"] } as const;
const publish = (version: number, done: () => Promise<void> = async () => {}) =>
  withActor(people.second.token, async (tx) => {
    const levels = ["Slabo", "Dobro", "Izvrsno"].map((label) => ({ label, descriptor: "" }));
    const criteria = [{ id: "topic", title: "Ogledna tema " + version, levels }];
    await tx.query("SELECT 1 FROM app.publish_assignment_rubric($1, $2, $3::jsonb)", [
      assignment,
      version,
      JSON.stringify(criteria),
    ]);
    await done();
  });

it("waits for publication and refuses to attach the old choice to a reworded criterion", async () => {
  expect(await store.list(token, work)).toMatchObject({ status: "ok", rubricVersion: 0 });
  const written = deferred<void>();
  const commit = deferred<void>();
  const publishing = publish(0, () => {
    written.resolve();
    return commit.promise;
  });
  await Promise.race([written.promise, publishing]);
  const waiting = store.save(token, work, "topic", passages, null, 0);
  try {
    await waitForBlocked();
  } finally {
    commit.resolve();
    await publishing;
  }
  expect(await waiting).toEqual({ status: "conflict" });
  expect(await store.list(token, work)).toMatchObject({
    status: "ok",
    rubricVersion: 1,
    criteria: [{ criterionId: "topic", passages: [] }],
  });

  // Reverse order. Start publication after the read and before the save RPC.
  const read = deferred<void>();
  const proceed = deferred<void>();
  const first = createWorkRubricAid((session, run) =>
    withActor(session, (tx) =>
      run({
        async query<Row extends pg.QueryResultRow>(sql: string, values?: readonly unknown[]) {
          const result = await tx.query<Row>(sql, values);
          if (sql.includes("list_work_rubric_aid(")) {
            read.resolve();
            await proceed.promise;
          }
          return result;
        },
      }),
    ),
  );
  const saving = first.save(token, work, "topic", passages, null, 1);
  await Promise.race([read.promise, saving]);
  const publication = publish(1);
  try {
    await waitForBlocked();
  } finally {
    proceed.resolve();
    await publication;
  }
  expect(await saving).toMatchObject({ status: "saved", aid: { passages: passages.list } });
  const rows = await admin.query(
    "SELECT rubric_version AS version, passages FROM collaboration.work_rubric_aid WHERE document_id = $1",
    [work],
  );
  expect(rows.rows).toEqual([{ version: 1, passages: passages.list }]);
  expect(await store.list(token, work)).toMatchObject({
    status: "ok",
    rubricVersion: 2,
    criteria: [{ criterionId: "topic", passages: [] }],
  });
  expect(await store.save(token, work, "topic", passages, null)).toMatchObject({ status: "saved" });
});
