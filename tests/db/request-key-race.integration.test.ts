import { createHash, randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor, type ActorTransaction } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// ARH-C1: one request key writes once. pgTAP (db/main/tests/436) runs in one transaction and cannot
// race two calls, so here two real connections do: the second request with the key arrives while the
// first is still open, waits for it, and then answers its outcome, conflicts, or writes when the
// first was rolled back.
// Every person, course, text and hash is invented; random ids of one random institution, removed
// afterwards. Loopback only.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The request key race test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const applicationName = `it_request_key_${suffix}`;
const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 2 });
const app = new pg.Pool({
  connectionString: process.env.APP_DATABASE_URL,
  max: 4,
  application_name: applicationName,
});
const withActor = createWithActor(app);

const institutionId = randomUUID();
const courseId = randomUUID();
const groupId = randomUUID();
const assignmentId = randomUUID();
const names = [
  "vesna",
  "marko",
  "ana",
  "dora",
  "iva",
  "luka",
  "petra",
  "nika",
  "maja",
  "lea",
  "tena",
] as const;
const teachers: readonly string[] = ["vesna", "marko"];
type Name = (typeof names)[number];
const people = Object.fromEntries(
  names.map((name) => [name, { id: randomUUID(), token: randomBytes(32).toString("base64url") }]),
) as Record<Name, { id: string; token: string }>;
// Each student's work is used by one test. Marko stops teaching while he marks Nika's.
const documents = {
  ana: `doc-ana-${suffix}`,
  dora: `doc-dora-${suffix}`,
  iva: `doc-iva-${suffix}`,
  luka: `doc-luka-${suffix}`,
  petra: `doc-petra-${suffix}`,
  nika: `doc-nika-${suffix}`,
  maja: `doc-maja-${suffix}`,
  lea: `doc-lea-${suffix}`,
  tena: `doc-tena-${suffix}`,
} as const;
type Student = keyof typeof documents;
const TEXT = `{"nodes":[{"children":[{"text":"Izmisljeni tekst ${suffix}.","type":"text"}],"id":"00000000-0000-4000-8000-000000000001","type":"paragraph"}],"schemaVersion":1}`;
const HASH = createHash("sha256").update(TEXT, "utf8").digest("hex");

const submit = (document: string) => async (tx: ActorTransaction) => {
  const requested = (
    await tx.query<{ outcome: string; requestId: string }>(
      'SELECT outcome, submission_request_id AS "requestId" FROM app.request_submission($1, 1)',
      [document],
    )
  ).rows[0]!;
  const recorded = (
    await tx.query<{ outcome: string }>("SELECT outcome FROM app.record_submission($1, $2)", [
      requested.requestId,
      HASH,
    ])
  ).rows[0]!;
  return [requested.outcome, recorded.outcome];
};
type Assess = (
  document: string,
  key: string,
  submissionId: string,
  value: number,
) => (tx: ActorTransaction) => Promise<boolean>;
/** Answers whether this call wrote. */
const grade: Assess = (document, key, submissionId, value) => async (tx) =>
  (
    await tx.query<{ created: boolean }>(
      "SELECT collaboration.put_work_grade_with_key($1, $2::uuid, $3::uuid, $4, NULL, false, true, NULL, NULL) AS created",
      [document, key, submissionId, String(value)],
    )
  ).rows[0]!.created;
const mark: Assess = (document, key, submissionId, value) => async (tx) =>
  !(
    await tx.query<{ replayed: boolean }>(
      "SELECT collaboration.save_work_rubric_mark_with_key($1, $2::uuid, $3::uuid, 'topic', $4::smallint, NULL) AS replayed",
      [document, key, submissionId, value],
    )
  ).rows[0]!.replayed;

/** The recorded submissions of a document, oldest first. */
const submissions = async (document: string) =>
  (
    await admin.query<{ id: string }>(
      `SELECT s.id FROM evidence.submission_request r
         JOIN evidence.submission s ON s.submission_request_id = r.id AND s.institution_id = r.institution_id
        WHERE r.document_id = $1 ORDER BY r.attempt`,
      [document],
    )
  ).rows.map(({ id }) => id);
const stored = async (document: string) =>
  (
    await admin.query<{ grades: string[]; marks: number[] }>(
      `SELECT ARRAY(SELECT grade FROM collaboration.work_grade WHERE document_id = $1 ORDER BY grade) AS grades,
              ARRAY(SELECT level::int FROM collaboration.work_rubric_level WHERE document_id = $1) AS marks`,
      [document],
    )
  ).rows[0]!;
const keysOf = async (name: Name) =>
  (
    await admin.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM institution.request_key WHERE user_id = $1",
      [people[name].id],
    )
  ).rows[0]!.n;
/** Hands the work in for the first time and answers the submission the teacher is shown. */
async function firstSubmission(student: Student) {
  expect(await withActor(people[student].token, submit(documents[student]))).toEqual([
    "requested",
    "recorded",
  ]);
  const [shown] = await submissions(documents[student]);
  return shown!;
}

/** Waits until a call matching `pattern` is in PostgreSQL and blocked by another transaction. */
async function waitForBlocked(pattern: string, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await admin.query<{ blocked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_stat_activity a
          WHERE a.application_name = $1 AND a.state = 'active' AND a.query ILIKE $2
            AND a.wait_event_type = 'Lock' AND cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0
       ) AS blocked`,
      [applicationName, `%${pattern}%`],
    );
    if (result.rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`The call ${pattern} did not reach PostgreSQL and wait on another transaction.`);
}

const ROLLED_BACK = new Error("The first request is rolled back on purpose.");
/** Runs `first` and keeps its transaction open until it is committed or rolled back. */
function hold<T>(token: string, first: (tx: ActorTransaction) => Promise<T>) {
  let started!: (value: T) => void;
  let failed!: (error: unknown) => void;
  let end!: (how: "commit" | "rollback") => void;
  const answered = new Promise<T>((resolve, reject) => {
    started = resolve;
    failed = reject;
  });
  const ending = new Promise<"commit" | "rollback">((resolve) => {
    end = resolve;
  });
  const done = withActor(token, async (tx) => {
    const value = await first(tx);
    started(value);
    if ((await ending) === "rollback") throw ROLLED_BACK;
    return value;
  });
  void done.catch(failed);
  return { answered, end, done };
}

const settle = <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ value, code: null as string | null }),
    (error: { code?: string }) => ({ value: null, code: error.code ?? "no code" }),
  );

beforeAll(async () => {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET CONSTRAINTS ALL DEFERRED");
    await client.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      institutionId,
      `it-request-key-${suffix}`,
    ]);
    for (const name of names) {
      const { id, token } = people[name];
      await client.query(
        `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          id,
          institutionId,
          `https://issuer-${suffix}.test`,
          `sub-${name}`,
          `${name}@${suffix}.example`,
        ],
      );
      await client.query(
        `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
         VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
        [token, id, institutionId],
      );
    }
    for (const teacher of ["vesna", "marko"] as const)
      await client.query(
        "INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at) VALUES ($1, $2, 'teacher', now())",
        [institutionId, people[teacher].id],
      );
    await client.query(
      `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
       VALUES ($1, $2, $3, '2026/2027', 'partially_allowed', $4)`,
      [courseId, institutionId, `Izmisljeni kolegij ${suffix}`, people.vesna.id],
    );
    for (const name of names)
      await client.query(
        "INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES ($1, $2, $3, $4)",
        [courseId, institutionId, people[name].id, teachers.includes(name) ? "teacher" : "student"],
      );
    await client.query(
      "INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by) VALUES ($1, $2, $3, 1, $4)",
      [assignmentId, courseId, institutionId, people.vesna.id],
    );
    await client.query(
      `INSERT INTO institution.assignment_version
         (assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
          ai_purposes, evidence_profile, import_allowed, created_by)
       VALUES ($1, 1, 'Izmisljeni zadatak', 'Sinteticki zadatak.', 'essay', now() - interval '1 day', now() + interval '1 day',
               'partially_allowed', ARRAY[]::text[], 'extended', false, $2)`,
      [assignmentId, people.vesna.id],
    );
    for (const [student, document] of Object.entries(documents) as [Name, string][]) {
      const { id } = people[student];
      await client.query(
        "INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id) VALUES ($1, 1, $2, $3)",
        [assignmentId, id, institutionId],
      );
      await client.query(
        "INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES ($1, $2, $3, $4)",
        [`project-${document}`, institutionId, assignmentId, id],
      );
      await client.query(
        `INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision, current_content_hash)
         VALUES ($1, $2, $3, $4, 1, $5)`,
        [document, institutionId, `project-${document}`, id, HASH],
      );
      await client.query(
        `INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
         VALUES ($1, $2, 0, NULL, $3, $4), ($1, $2, 1, 0, $3, $5)`,
        [document, institutionId, id, "a".repeat(64), HASH],
      );
      await client.query(
        "INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body) VALUES ($1, $2, 1, $3)",
        [document, institutionId, TEXT],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

afterAll(async () => {
  try {
    await app.end();
  } finally {
    await cleanUp();
  }
});

async function cleanUp() {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    // Disposable synthetic rows only; the append-only triggers stay active in normal operation.
    await client.query("SET LOCAL session_replication_role = replica");
    for (const table of [
      "institution.request_key",
      "collaboration.work_grade",
      "collaboration.work_rubric_level",
      "audit.access_log",
      "evidence.submission_return",
      "evidence.submission",
      "evidence.submission_request",
      "evidence.document_checkpoint",
      "evidence.document_revision",
      "evidence.document",
      "evidence.project",
      "institution.notice_acknowledgment",
    ]) {
      await client.query(`DELETE FROM ${table} WHERE institution_id = $1`, [institutionId]);
    }
    await client.query("DELETE FROM institution.assignment_version WHERE assignment_id = $1", [
      assignmentId,
    ]);
    for (const table of [
      "institution.assignment",
      "institution.seminar_group_teacher",
      "institution.seminar_group_member",
      "institution.seminar_group",
      "institution.course_member",
      "institution.course",
      "institution.institution_role",
      "identity.session",
      "identity.user_account",
    ]) {
      await client.query(`DELETE FROM ${table} WHERE institution_id = $1`, [institutionId]);
    }
    await client.query("DELETE FROM identity.institution WHERE id = $1", [institutionId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    await admin.end();
  }
}

type Stored = Awaited<ReturnType<typeof stored>>;
const grades = (value: number): Stored => ({ grades: [String(value)], marks: [] });
const marks = (value: number): Stored => ({ grades: [], marks: [value] });
const GRADE = { what: "grade", call: "put_work_grade_with_key", assess: grade, one: grades };
const MARK = { what: "mark", call: "save_work_rubric_mark_with_key", assess: mark, one: marks };

/** The second request arrives while the first is open; answers what the second one got. */
async function race(
  { call, assess }: typeof GRADE,
  document: string,
  shown: string,
  second: number,
  how: "commit" | "rollback",
) {
  const key = randomUUID();
  const first = hold(people.vesna.token, assess(document, key, shown, 2));
  let repeating: ReturnType<typeof settle<boolean>>;
  try {
    expect(await first.answered).toBe(true);
    repeating = settle(withActor(people.vesna.token, assess(document, key, shown, second)));
    await waitForBlocked(call);
  } finally {
    first.end(how);
  }
  if (how === "commit") await first.done;
  else await expect(first.done).rejects.toBe(ROLLED_BACK);
  return { key, outcome: await repeating };
}

/** Marko's repeated mark waits on his open first one; `end` ($1 course, $2 Marko) has to wait too. */
async function expectHeldWhileRepeating(student: Student, end: string) {
  const document = documents[student];
  const shown = await firstSubmission(student);
  const key = randomUUID();
  const first = hold(people.marko.token, mark(document, key, shown, 2));
  let repeating: ReturnType<typeof settle<boolean>>;
  const client = await admin.connect();
  try {
    expect(await first.answered).toBe(true);
    repeating = settle(withActor(people.marko.token, mark(document, key, shown, 2)));
    await waitForBlocked(MARK.call);
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '300ms'");
    // 55P03: the open marks hold the relation, so its end waits for them.
    await expect(client.query(end, [courseId, people.marko.id])).rejects.toMatchObject({
      code: "55P03",
    });
  } finally {
    await client.query("ROLLBACK");
    client.release();
    first.end("commit");
  }
  await first.done;
  expect(await repeating).toEqual({ value: false, code: null });
  expect(await stored(document)).toEqual(marks(2));
}

describe("one request key, over two real connections", () => {
  it.each([
    { ...GRADE, student: "ana" },
    { ...MARK, student: "dora" },
  ] as const)(
    "the same $what sent twice at once is written once, also after a newer one",
    async ({ student, ...write }) => {
      const document = documents[student];
      const shown = await firstSubmission(student);
      const { key, outcome } = await race(write, document, shown, 2, "commit");
      expect(outcome).toEqual({ value: false, code: null });
      expect(await stored(document)).toEqual(write.one(2));

      // A late repeat on another connection does not bring the old value back.
      const newer = withActor(
        people.vesna.token,
        write.what === "grade"
          ? async (tx) =>
              (
                await tx.query<{ created: boolean }>(
                  "SELECT collaboration.put_work_grade($1, '4', 'Izmišljeni razlog.', false) AS created",
                  [document],
                )
              ).rows[0]!.created
          : mark(document, randomUUID(), shown, 1),
      );
      expect(await newer).toBe(true);
      const after = write.what === "grade" ? { grades: ["2", "4"], marks: [] } : marks(1);
      expect(await stored(document)).toEqual(after);
      expect(await withActor(people.vesna.token, write.assess(document, key, shown, 2))).toBe(
        false,
      );
      expect(await stored(document)).toEqual(after);
    },
  );

  it.each([
    { ...GRADE, student: "iva", rival: "petra" },
    { ...MARK, student: "luka", rival: "maja" },
  ] as const)(
    "another $what under the same key waits, then conflicts; after a rollback it is written",
    async ({ student, rival, ...write }) => {
      const document = documents[student];
      const shown = await firstSubmission(student);
      // First the rollback: the key went with it, so the same key takes another content.
      const freed = await race(write, document, shown, 1, "rollback");
      expect(freed.outcome).toEqual({ value: true, code: null });
      expect(await stored(document)).toEqual(write.one(1));

      const taken = await race(write, documents[rival], await firstSubmission(rival), 1, "commit");
      expect(taken.outcome).toEqual({ value: null, code: "ZD409" });
      expect(await stored(documents[rival])).toEqual(write.one(2));
    },
  );

  it("the place of a teacher in the course cannot end while a repeated mark waits on the key", async () => {
    await expectHeldWhileRepeating(
      "lea",
      "UPDATE institution.course_member SET member_to = now() WHERE course_id = $1 AND user_id = $2",
    );
  });

  it("a teacher whose relation ends while a repeated mark waits is refused, not given the outcome", async () => {
    const document = documents.nika;
    const shown = await firstSubmission("nika");
    const key = randomUUID();
    const before = await keysOf("marko");
    expect(await withActor(people.marko.token, mark(document, key, shown, 2))).toBe(true);
    const client = await admin.connect();
    let repeating: ReturnType<typeof settle<boolean>>;
    try {
      await client.query("BEGIN");
      await client.query("SELECT 1 FROM evidence.document WHERE id = $1 FOR UPDATE", [document]);
      const ended = await client.query(
        "UPDATE institution.course_member SET member_to = now() WHERE course_id = $1 AND user_id = $2",
        [courseId, people.marko.id],
      );
      expect(ended.rowCount).toBe(1);
      repeating = settle(withActor(people.marko.token, mark(document, key, shown, 2)));
      await waitForBlocked(MARK.call);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    expect(await repeating).toEqual({ value: null, code: "ZD403" });
    expect(await stored(document)).toEqual(marks(2));
    expect(await keysOf("marko")).toBe(before + 1);
  });

  // After the test above Marko has no place in the course, only the one in Tena's group.
  // That place is older than her work: a group teacher does not reach work begun before it.
  it("nor can the place of a teacher of a group", async () => {
    await admin.query(
      "INSERT INTO institution.seminar_group (id, course_id, institution_id, name, created_by) VALUES ($1, $2, $3, 'Izmisljena grupa', $4)",
      [groupId, courseId, institutionId, people.vesna.id],
    );
    for (const [table, name] of [
      ["seminar_group_member", "tena"],
      ["seminar_group_teacher", "marko"],
    ] as const)
      await admin.query(
        `INSERT INTO institution.${table} (group_id, course_id, institution_id, user_id, assigned_by, valid_from) VALUES ($1, $2, $3, $4, $5, now() - interval '1 day')`,
        [groupId, courseId, institutionId, people[name].id, people.vesna.id],
      );
    await expectHeldWhileRepeating(
      "tena",
      "UPDATE institution.seminar_group_teacher SET valid_to = now() WHERE course_id = $1 AND user_id = $2",
    );
  });
});
