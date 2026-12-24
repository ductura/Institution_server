import { createHash, randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor, sessionTeamDocumentChanges, type WithActor } from "../index.ts";

// IP-6: the changes of a team's shared document read next to a member's
// leaving, a new change and a submission. pgTAP (506-team-document-changes-since.sql)
// runs in one transaction and cannot hold two open, so here real connections
// race. (a) The read stands on one snapshot: held at its last step while the
// others commit, it still answers from the state it began with, list and
// authors alike. (b) What commits before that snapshot counts in whole. (c) The
// read waits for no open write, and no write waits for it.
// Loopback only; random synthetic rows, removed afterwards. Every person,
// course and faculty here is invented.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const LOCAL_HOSTS = ["127.0.0.1", "localhost", "[::1]"];
if (!LOCAL_HOSTS.includes(new URL(SAFE_ADMIN_URL).hostname))
  throw new Error(
    "The team changes race test runs only against a loopback database (DATABASE_URL).",
  );
const suffix = randomBytes(5).toString("hex");
// The login exists only while this file runs.
const login = `it_team_changes_race_${suffix}`;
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
const teacher = person();
type Person = ReturnType<typeof person>;
type Pair = { key: string; team: string; holder: Person; member: Person };
// One team for each test: what one leaves behind does not reach another.
const keys = ["leave", "write", "submit", "between-leave", "between-write", "open"] as const;
const pairs = Object.fromEntries(
  keys.map((key) => [key, { key, team: randomUUID(), holder: person(), member: person() }]),
) as Record<(typeof keys)[number], Pair>;
const all = Object.values(pairs);
const students = all.flatMap(({ holder, member }) => [holder, member]);
const nameOf = (one: Person) => `Osoba ${one.id.slice(0, 8)}`;
const documentOf = (pair: Pair) => `doc-${pair.key}-${suffix}`;
const sha = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const textAt = (revision: number) => (revision === 0 ? "" : `Izmisljeni odlomak ${revision}.`);
const segmentHash = (pair: Pair, revision: number) => sha(`${documentOf(pair)}/${revision}`);

const READ = "team_document_changes_since";

async function waitForBlocked(timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await admin.query<{ blocked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_stat_activity a
          WHERE a.application_name = $1 AND a.state = 'active' AND a.query ILIKE $2
            AND cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0
       ) AS blocked`,
      [applicationName, `%${READ}%`],
    );
    if (result.rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("The read did not reach PostgreSQL and wait on the open transaction.");
}

type Write = { sql: string; values: unknown[]; outcome: string | null };
// Leaving answers with no team.
const leave = (): Write => ({
  sql: "SELECT app.team_action($1, 'leave', NULL) AS outcome",
  values: [assignment],
  outcome: null,
});
const change = (pair: Pair, revision: number, by: Person): Write => ({
  sql: `SELECT outcome FROM app.commit_evidence_segment(
          $1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, NULL::jsonb, NULL::jsonb)`,
  values: [
    documentOf(pair),
    `request-${revision}`,
    revision - 1,
    sha(textAt(revision - 1)),
    sha(textAt(revision)),
    JSON.stringify({
      evidencePackageId: documentOf(pair),
      documentId: documentOf(pair),
      sessionId: `session-${by.id}`,
      segmentId: `seg-${pair.key}-${suffix}-${revision}`,
      evidenceSchema: "ductus-evidence-segment-v2",
      canonicalization: "RFC8785-JCS",
      hashAlgorithm: "sha256",
      evidenceProfileId: "standard-v1",
      sequenceFrom: revision,
      sequenceTo: revision,
      eventCount: 1,
      observedStartedAt: "2026-10-14T10:00:00.000Z",
      observedEndedAt: "2026-10-14T10:00:00.000Z",
      segmentHash: segmentHash(pair, revision),
      predecessorSegmentHash: revision === 1 ? null : segmentHash(pair, revision - 1),
      payloadBytes: 100 + revision,
    }),
    segmentHash(pair, revision),
    `synthetic://${documentOf(pair)}/${revision}`,
    textAt(revision),
  ],
  outcome: "reserved",
});

async function write(by: Person, { sql, values, outcome }: Write): Promise<void> {
  const row = await withActor(by.token, async (tx) => (await tx.query(sql, values)).rows[0]);
  expect(row).toMatchObject({ outcome });
}

async function submit(by: Person, pair: Pair, revision: number): Promise<void> {
  const requested = await withActor(
    by.token,
    async (tx) =>
      (
        await tx.query(
          "SELECT outcome, submission_request_id::text AS id FROM app.request_submission($1, $2)",
          [documentOf(pair), revision],
        )
      ).rows[0] as { outcome: string; id: string },
  );
  await write(by, {
    sql: "SELECT outcome FROM app.record_submission($1::uuid, $2)",
    values: [requested.id, sha(textAt(revision))],
    outcome: "recorded",
  });
}

const read = (by: Person, pair: Pair, fromRevision = 0, through: WithActor = withActor) =>
  sessionTeamDocumentChanges(through, by.token).readChanges(documentOf(pair), fromRevision, 256);

/** What a read of the whole list answers when `authors` wrote the changes, in order. */
const listOf = (pair: Pair, authors: Person[]) => ({
  status: "found",
  headRevision: authors.length,
  headSegmentHash: segmentHash(pair, authors.length),
  changes: authors.map((author, index) => ({
    revision: index + 1,
    segmentHash: segmentHash(pair, index + 1),
    author: { givenName: nameOf(author), familyName: "Probna" },
  })),
});

/** The read stops at its last step, the names, while `between` commits. */
async function readHeldWhile(by: Person, pair: Pair, between: () => Promise<unknown>) {
  const holder = await admin.connect();
  let held: ReturnType<typeof read> | undefined;
  try {
    await holder.query("BEGIN");
    await holder.query("LOCK TABLE identity.person_name IN ACCESS EXCLUSIVE MODE");
    held = read(by, pair);
    held.catch(() => undefined);
    await waitForBlocked();
    await between();
  } finally {
    await holder.query("ROLLBACK");
    holder.release();
  }
  return held;
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

/** The read of the work is done, the read of its changes is not yet sent, and `between` commits. */
async function readAfter(by: Person, pair: Pair, between: () => Promise<unknown>) {
  const reached = gate();
  const go = gate();
  const stopping: WithActor = (token, run) =>
    withActor(token, (tx) =>
      run({
        ...tx,
        query: (async (sql: string, values?: unknown[]) => {
          if (sql.includes(READ)) {
            reached.open();
            await go.opened;
          }
          return tx.query(sql, values);
        }) as typeof tx.query,
      }),
    );
  const reading = read(by, pair, 0, stopping);
  try {
    await Promise.race([
      reached.opened,
      reading.then(() => {
        throw new Error("The read ended before it asked for the changes.");
      }),
    ]);
    await between();
  } finally {
    go.open();
  }
  return reading;
}

/** `between` runs while the write is done but not committed. */
async function writeOpenWhile(by: Person, open: Write, between: () => Promise<unknown>) {
  const reached = gate();
  const go = gate();
  const writing = withActor(by.token, async (tx) => {
    const row = (await tx.query(open.sql, open.values)).rows[0];
    reached.open();
    await go.opened;
    return row;
  });
  try {
    await Promise.race([reached.opened, writing]);
    await between();
  } finally {
    go.open();
  }
  expect(await writing).toMatchObject({ outcome: open.outcome });
}

beforeAll(async () => {
  const role = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_app', $1::text, $2::text) AS ddl",
    [login, password],
  );
  await admin.query(role.rows[0]!.ddl);
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    faculty,
    `team-changes-race-${suffix}`,
  ]);
  await admin.query(
    "INSERT INTO institution.institution_settings (institution_id, display_name) VALUES ($1, 'Izmisljeni fakultet promjene tima')",
    [faculty],
  );
  await admin.query(
    "INSERT INTO evidence.domain (institution_id, region) VALUES ($1, 'eu-central-1')",
    [faculty],
  );
  for (const one of [teacher, ...students]) {
    await admin.query(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, 'https://issuer.example', $3, $4)`,
      [one.id, faculty, `${suffix}-${one.id}`, `${suffix}-${one.id}@team-changes.example`],
    );
    await admin.query(
      "INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at) VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now()+interval '1 hour')",
      [one.token, one.id, faculty],
    );
  }
  await admin.query(
    "INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at) VALUES ($1, $2, 'teacher', now())",
    [faculty, teacher.id],
  );
  await admin.query(
    `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
     VALUES ($1, $2, 'Izmisljeni kolegij promjene tima', '2026/2027', 'partially_allowed', $3)`,
    [course, faculty, teacher.id],
  );
  await admin.query(
    "INSERT INTO institution.course_holder (course_id, institution_id, user_id, assigned_by) VALUES ($1, $2, $3, $3)",
    [course, faculty, teacher.id],
  );
  for (const one of [teacher, ...students])
    await admin.query(
      "INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES ($1, $2, $3, $4)",
      [course, faculty, one.id, one === teacher ? "teacher" : "student"],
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
    [assignment, course, faculty, teacher.id],
  );
  for (const one of students) {
    await admin.query(
      "INSERT INTO identity.student_affiliation (user_id, institution_id) VALUES ($1, $2)",
      [one.id, faculty],
    );
    await admin.query(
      `INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
       VALUES ($1, 1, $2, $3)`,
      [assignment, one.id, faculty],
    );
  }
  // The holder's own empty work, which becomes the team's document at the start.
  for (const pair of all) {
    await admin.query(
      `WITH project AS (INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
                   VALUES ($1, $2, $3, $4)),
       document AS (INSERT INTO evidence.document
                      (id, institution_id, project_id, principal_id, current_revision, current_content_hash)
                    VALUES ($1, $2, $1, $4, 0, $5)),
       package AS (INSERT INTO evidence.package
                     (id, institution_id, evidence_domain_id, document_id, project_id, principal_id,
                      evidence_profile_id, max_payload_bytes)
                   SELECT $1, $2, d.id, $1, $1, $4, 'standard-v1', 2097152
                     FROM evidence.domain d WHERE d.institution_id = $2)
       INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
       VALUES ($1, $2, 0, NULL, $4, $5)`,
      [documentOf(pair), faculty, assignment, pair.holder.id, sha(textAt(0))],
    );
  }
  for (const one of students)
    await admin.query(
      "INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name) VALUES ($1, $2, $3, 'Probna')",
      [one.id, faculty, nameOf(one)],
    );
  await admin.query(
    `INSERT INTO institution.assignment_team_setting
       (institution_id, assignment_id, enabled, min_size, max_size, formation, document_mode, set_by)
     VALUES ($1, $2, true, 2, 4, 'student_choice', 'shared_document', $3)`,
    [faculty, assignment, teacher.id],
  );
  for (const pair of all) {
    await admin.query(
      "INSERT INTO institution.work_team (id, institution_id, assignment_id, created_by) VALUES ($1, $2, $3, $4)",
      [pair.team, faculty, assignment, teacher.id],
    );
    for (const one of [pair.holder, pair.member])
      await admin.query(
        `INSERT INTO institution.work_team_member_event
           (institution_id, assignment_id, team_id, student_id, action, actor_id, actor_role)
         VALUES ($1, $2, $3, $4, 'join', $4, 'student')`,
        [faculty, assignment, pair.team, one.id],
      );
    const started = await withActor(
      pair.holder.token,
      async (tx) =>
        (
          await tx.query("SELECT document_id AS document FROM app.open_student_work($1, true)", [
            assignment,
          ])
        ).rows[0],
    );
    expect(started).toEqual({ document: documentOf(pair) });
    await write(pair.holder, change(pair, 1, pair.holder));
    await write(pair.member, change(pair, 2, pair.member));
  }
}, 60_000);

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

describe("the changes of a team's document read next to other transactions, real connections", () => {
  it("a read that began before a member left ends for that member, and the next one finds nothing", async () => {
    const pair = pairs.leave;
    const held = await readHeldWhile(pair.member, pair, () => write(pair.member, leave()));
    expect(held).toMatchObject(listOf(pair, [pair.holder, pair.member]));
    expect(await read(pair.member, pair)).toEqual({ status: "not_found" });
    // The one who left stays the author of what they wrote.
    expect(await read(pair.holder, pair)).toMatchObject(listOf(pair, [pair.holder, pair.member]));
  });

  it("a change that commits during a read is in the next one, with its author", async () => {
    const pair = pairs.write;
    const { holder, member } = pair;
    const held = await readHeldWhile(member, pair, () => write(holder, change(pair, 3, holder)));
    expect(held).toMatchObject(listOf(pair, [holder, member]));
    expect(await read(member, pair)).toMatchObject(listOf(pair, [holder, member, holder]));
  });

  it("a submission recorded during a read, with a change after it, does not mix two states", async () => {
    const pair = pairs.submit;
    const { holder, member } = pair;
    const held = await readHeldWhile(holder, pair, async () => {
      await write(member, change(pair, 3, member));
      await submit(member, pair, 3);
    });
    expect(held).toMatchObject(listOf(pair, [holder, member]));
    expect(await read(holder, pair)).toMatchObject(listOf(pair, [holder, member, member]));
  });

  it("who left after the work was found, but before its changes were read, reads none", async () => {
    const pair = pairs["between-leave"];
    expect(await readAfter(pair.member, pair, () => write(pair.member, leave()))).toEqual({
      status: "not_found",
    });
  });

  it("a change committed at the same point is read in whole", async () => {
    const pair = pairs["between-write"];
    const { holder, member } = pair;
    expect(
      await readAfter(member, pair, () => write(holder, change(pair, 3, holder))),
    ).toMatchObject(listOf(pair, [holder, member, holder]));
  });

  it("the read waits for no open write and sees none of it before its commit", async () => {
    const pair = pairs.open;
    const { holder, member } = pair;
    for (const [by, open, next] of [
      [holder, change(pair, 3, holder), listOf(pair, [holder, member, holder])],
      [member, leave(), { status: "not_found" }],
    ] as const) {
      const before = await read(member, pair);
      expect(before).toMatchObject({ status: "found" });
      await writeOpenWhile(by, open, async () => {
        expect(await read(member, pair)).toEqual(before);
      });
      expect(await read(member, pair)).toMatchObject(next);
    }
  });
});
