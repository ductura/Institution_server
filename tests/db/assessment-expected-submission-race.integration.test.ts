import { createHash, randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor, type ActorTransaction } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// ARH-C1: a grade and a rubric mark hold only for the submission the teacher was shown. pgTAP
// (db/main/tests/428) runs in one transaction and cannot race two calls, so here two real
// connections do. While the assessment waits on the document, the work is returned and handed in
// again: the submission the teacher saw is live in the snapshot the call started with and is not
// live once it holds the lock. A comparison made before the lock would accept it and write.
// Every person, course, text and hash is invented; random ids of one random institution, removed
// afterwards. Loopback only.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The assessment race test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const applicationName = `it_assessment_${suffix}`;
const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 2 });
const app = new pg.Pool({
  connectionString: process.env.APP_DATABASE_URL,
  max: 4,
  application_name: applicationName,
});
const withActor = createWithActor(app);

const institutionId = randomUUID();
const courseId = randomUUID();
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
  "mila",
  "tara",
  "lana",
  "zora",
  "sara",
] as const;
const teachers: readonly string[] = ["vesna", "marko"];
type Name = (typeof names)[number];
const people = Object.fromEntries(
  names.map((name) => [name, { id: randomUUID(), token: randomBytes(32).toString("base64url") }]),
) as Record<Name, { id: string; token: string }>;
// Ana's work races a grade, Dora's a rubric mark, Iva's is assessed before it is returned,
// Luka's races a second return.
// Petra's is only returned while a grade waits. Marko stops teaching while he marks Nika's.
// Mila's and Tara's race a new version of the rubric (OC-7).
// Zora's and Sara's submissions race an explanation of an event (R-4).
const documents = {
  ana: `doc-ana-${suffix}`,
  dora: `doc-dora-${suffix}`,
  iva: `doc-iva-${suffix}`,
  luka: `doc-luka-${suffix}`,
  petra: `doc-petra-${suffix}`,
  nika: `doc-nika-${suffix}`,
  mila: `doc-mila-${suffix}`,
  tara: `doc-tara-${suffix}`,
  lana: `doc-lana-${suffix}`,
  zora: `doc-zora-${suffix}`,
  sara: `doc-sara-${suffix}`,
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
const returnWork = (document: string, submissionId: string) => async (tx: ActorTransaction) =>
  (
    await tx.query<{ outcome: string }>(
      "SELECT outcome FROM app.return_work_for_revision($1, 'Izmišljeni komentar za doradu.', now() + interval '10 days', $2::uuid)",
      [document, submissionId],
    )
  ).rows[0]!.outcome;
const actAs = (tx: ActorTransaction, token: string) =>
  tx.query(
    "SELECT set_config('app.session_token_hash', encode(sha256(convert_to($1, 'UTF8')), 'hex'), true)",
    [token],
  );
/** The teacher returns the work and the student hands it in again, committed as one change. */
const returnAndResubmit =
  (student: Student, submissionId: string) => async (tx: ActorTransaction) => {
    const returned = await returnWork(documents[student], submissionId)(tx);
    await actAs(tx, people[student].token);
    const submitted = await submit(documents[student])(tx);
    // withActor checks on exit that the session it opened is still the one in force.
    await actAs(tx, people.vesna.token);
    return [returned, ...submitted];
  };
const grade = (document: string, submissionId: string) => async (tx: ActorTransaction) =>
  (
    await tx.query<{ created: boolean }>(
      "SELECT collaboration.put_work_grade_for_submission($1, $2::uuid, '4', NULL, false, true, NULL, NULL) AS created",
      [document, submissionId],
    )
  ).rows[0]!.created;
const mark = (document: string, submissionId: string) => async (tx: ActorTransaction) =>
  (
    await tx.query<{ level: number }>(
      "SELECT level FROM collaboration.save_work_rubric_mark_for_submission($1, $2::uuid, 'topic', 2::smallint, NULL)",
      [document, submissionId],
    )
  ).rows[0]!.level;

const explain = (document: string) => async (tx: ActorTransaction) =>
  (
    await tx.query<{ eventId: string }>(
      `SELECT event_id AS "eventId" FROM app.add_work_event_explanation($1, 'pastes/0', 'own_notes', NULL, NULL)`,
      [document],
    )
  ).rows[0]!.eventId;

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
    await admin.query<{ grades: number; marks: number }>(
      `SELECT (SELECT count(*)::int FROM collaboration.work_grade WHERE document_id = $1) AS grades,
              (SELECT count(*)::int FROM collaboration.work_rubric_level WHERE document_id = $1) AS marks`,
      [document],
    )
  ).rows[0]!;
const returnedSubmissions = async (document: string) =>
  (
    await admin.query<{ id: string }>(
      "SELECT submission_id AS id FROM evidence.submission_return WHERE document_id = $1",
      [document],
    )
  ).rows.map(({ id }) => id);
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

/** Runs `first` and keeps its transaction open until `release` is called. */
function hold<T>(token: string, first: (tx: ActorTransaction) => Promise<T>) {
  let started!: (value: T) => void;
  let failed!: (error: unknown) => void;
  let release!: () => void;
  const answered = new Promise<T>((resolve, reject) => {
    started = resolve;
    failed = reject;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const done = withActor(token, async (tx) => {
    const value = await first(tx);
    started(value);
    await held;
    return value;
  });
  void done.catch(failed);
  return { answered, release, done };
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
      `it-assessment-${suffix}`,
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
      "collaboration.assessment_publication",
      "collaboration.work_rubric_level",
      "audit.access_log",
      "evidence.event_explanation",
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
    await client.query(
      "DELETE FROM institution.assignment_rubric_version WHERE assignment_id = $1",
      [assignmentId],
    );
    await client.query("DELETE FROM institution.assignment_version WHERE assignment_id = $1", [
      assignmentId,
    ]);
    for (const table of [
      "institution.assignment",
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

describe("an assessment against a new submission, over two real connections", () => {
  it.each([
    { what: "grade", student: "ana", call: "put_work_grade_for_submission", assess: grade },
    { what: "mark", student: "dora", call: "save_work_rubric_mark_for_submission", assess: mark },
  ] as const)(
    "new submission first: the $what waits on the document, then conflicts and writes nothing",
    async ({ what, student, call, assess }) => {
      const document = documents[student];
      const shown = await firstSubmission(student);
      const change = hold(people.vesna.token, returnAndResubmit(student, shown));
      let assessing: ReturnType<typeof settle<number | boolean>>;
      try {
        expect(await change.answered).toEqual(["returned", "requested", "recorded"]);
        assessing = settle(
          withActor<number | boolean>(people.vesna.token, assess(document, shown)),
        );
        await waitForBlocked(call);
      } finally {
        change.release();
      }
      await change.done;
      // The comparison must see the commit it waited for, not its older snapshot.
      expect(await assessing).toEqual({ value: null, code: "ZD409" });
      expect(await stored(document)).toEqual({ grades: 0, marks: 0 });

      // The submission that is live now is assessed.
      const live = (await submissions(document))[1]!;
      expect(live).not.toBe(shown);
      await withActor<number | boolean>(people.vesna.token, assess(document, live));
      expect(await stored(document)).toEqual(
        what === "grade" ? { grades: 1, marks: 0 } : { grades: 0, marks: 1 },
      );
    },
  );

  it("new submission first: a return waits on the document, then conflicts and returns nothing", async () => {
    const document = documents.luka;
    const shown = await firstSubmission("luka");
    const change = hold(people.vesna.token, returnAndResubmit("luka", shown));
    let returning: ReturnType<typeof settle<string>>;
    try {
      expect(await change.answered).toEqual(["returned", "requested", "recorded"]);
      returning = settle(withActor(people.vesna.token, returnWork(document, shown)));
      await waitForBlocked("return_work_for_revision");
    } finally {
      change.release();
    }
    await change.done;
    expect(await returning).toEqual({ value: null, code: "ZD409" });
    // Only the return that came first is recorded, and the new submission stays live.
    expect(await returnedSubmissions(document)).toEqual([shown]);
  });

  it("return first, with no new submission: the grade waits on the document, then conflicts", async () => {
    const document = documents.petra;
    const shown = await firstSubmission("petra");
    const change = hold(people.vesna.token, returnWork(document, shown));
    let assessing: ReturnType<typeof settle<boolean>>;
    try {
      expect(await change.answered).toBe("returned");
      assessing = settle(withActor(people.vesna.token, grade(document, shown)));
      await waitForBlocked("put_work_grade_for_submission");
    } finally {
      change.release();
    }
    await change.done;
    expect(await assessing).toEqual({ value: null, code: "ZD409" });
    expect(await stored(document)).toEqual({ grades: 0, marks: 0 });
  });

  it("a teacher whose relation ends while the mark waits is refused, not told of a conflict", async () => {
    const document = documents.nika;
    await firstSubmission("nika");
    const client = await admin.connect();
    let marking: ReturnType<typeof settle<number>>;
    try {
      await client.query("BEGIN");
      await client.query("SELECT 1 FROM evidence.document WHERE id = $1 FOR UPDATE", [document]);
      const ended = await client.query(
        "UPDATE institution.course_member SET member_to = now() WHERE course_id = $1 AND user_id = $2",
        [courseId, people.marko.id],
      );
      expect(ended.rowCount).toBe(1);
      // Not a submission of this work: a comparison that came first would answer ZD409.
      marking = settle(withActor(people.marko.token, mark(document, randomUUID())));
      await waitForBlocked("save_work_rubric_mark_for_submission");
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    expect(await marking).toEqual({ value: null, code: "ZD403" });
    expect(await stored(document)).toEqual({ grades: 0, marks: 0 });
  });

  it("assessment first: the return waits on the document, and the grade and the mark stay", async () => {
    const document = documents.iva;
    const shown = await firstSubmission("iva");
    const assessing = hold(people.vesna.token, async (tx) => [
      await grade(document, shown)(tx),
      await mark(document, shown)(tx),
    ]);
    let returning: ReturnType<typeof settle<string>>;
    try {
      expect(await assessing.answered).toEqual([true, 2]);
      returning = settle(withActor(people.vesna.token, returnWork(document, shown)));
      await waitForBlocked("return_work_for_revision");
    } finally {
      assessing.release();
    }
    await assessing.done;
    expect(await returning).toEqual({ value: "returned", code: null });
    expect(await stored(document)).toEqual({ grades: 1, marks: 1 });
  });
});

// OC-85: pin down the transitions a fresh confirmation must distinguish. No second-factor
// policy here. A change needs a reason even if a draft already holds the new value.
it("decides first publication, retry and correction under the lock, including after a draft", async () => {
  const document = documents.lana;
  const submission = await firstSubmission("lana");
  const teacher = people.vesna.token;
  const write =
    (sql: string, ...args: unknown[]) =>
    async (tx: ActorTransaction) =>
      (await tx.query<{ created: boolean }>(sql, [document, ...args])).rows[0]!.created;
  const shown = () =>
    withActor(
      people.lana.token,
      async (tx) =>
        (
          await tx.query<{ grade: string; previousGrade: string | null; points: number | null }>(
            'SELECT grade, previous_grade AS "previousGrade", points::int FROM collaboration.read_work_grade($1)',
            [document],
          )
        ).rows,
    );
  const justified = await withActor(
    teacher,
    write(
      "SELECT created FROM collaboration.publish_assessment($1, 0, '[]', 'Ogledno obrazloženje.')",
    ),
  );
  expect(justified).toBe(true);
  expect(await shown()).toEqual([]);

  // Both writers initially see no grade. The second must wait, then see a correction
  // requiring a reason. A decision from its original snapshot would allow a second first grade.
  const first = write("SELECT collaboration.put_work_grade($1, '3', NULL, true) AS created");
  const publish = hold(teacher, first);
  let correction: ReturnType<typeof settle<boolean>>;
  try {
    expect(await publish.answered).toBe(true);
    correction = settle(
      withActor(
        teacher,
        write(
          "SELECT collaboration.put_work_grade_for_submission($1, $2::uuid, '4', NULL, true, true, NULL, NULL) AS created",
          submission,
        ),
      ),
    );
    await waitForBlocked("put_work_grade_for_submission");
  } finally {
    publish.release();
  }
  await publish.done;
  expect(await correction).toEqual({ value: null, code: "ZD422" });
  expect(await withActor(teacher, first)).toBe(false);
  expect((await stored(document)).grades).toBe(1);
  const initial = { grade: "3", previousGrade: null, points: null };
  expect(await shown()).toEqual([initial]);

  const change = write(
    "SELECT collaboration.put_work_grade_with_key($1, $2::uuid, $3::uuid, '4', 'Ispravak.', true, false, 80, 100) AS created",
    randomUUID(),
    submission,
  );
  expect(await withActor(teacher, change)).toBe(true);
  const changed = { grade: "4", previousGrade: "3", points: 80 };
  expect(await shown()).toEqual([initial, changed]);
  expect(
    await withActor(
      teacher,
      write(
        "SELECT collaboration.put_work_grade($1, '5', 'Novi nacrt.', false, 80, 100) AS created",
      ),
    ),
  ).toBe(true);

  // The key replays the earlier success without undoing the draft. Publishing that draft
  // still changes the student's grade even though it matches the latest teacher row.
  expect(await withActor(teacher, change)).toBe(false);
  const publishDraft = (reason: string | null) =>
    withActor(
      teacher,
      write(
        "SELECT collaboration.put_work_grade_for_rubric($1, 0, true, $2::uuid, NULL, '5', $3, true, true, NULL, NULL) AS created",
        submission,
        reason,
      ),
    );
  expect(await settle(publishDraft(null))).toEqual({ value: null, code: "ZD422" });
  expect((await stored(document)).grades).toBe(3);
  expect(await shown()).toEqual([initial, changed]);
  expect(await publishDraft("Nakon pregleda.")).toBe(true);
  expect(await publishDraft(null)).toBe(false);
  expect((await stored(document)).grades).toBe(4);
  const final = { grade: "5", previousGrade: "4", points: 80 };
  expect(await shown()).toEqual([initial, changed, final]);

  // A points-only correction has the same grade but is a new publication.
  const points = (reason: string | null) =>
    withActor(
      teacher,
      write("SELECT collaboration.put_work_grade($1, '5', $2, true, 95, 100) AS created", reason),
    );
  expect(await settle(points(null))).toEqual({ value: null, code: "ZD422" });
  expect(await shown()).toEqual([initial, changed, final]);
  expect(await points("Ispravak bodova.")).toBe(true);
  expect(await points(null)).toBe(false);
  expect((await stored(document)).grades).toBe(5);
  expect(await shown()).toEqual([
    initial,
    changed,
    final,
    { grade: "5", previousGrade: "5", points: 95 },
  ]);
});

// OC-7 (attack plan Ductus#2094, 6.2): a grade and a new rubric version hold the same assignment row,
// so the grade records the version in force when it is written. Last, as version 0 ends here.
describe("a grade against a new rubric version, over two real connections", () => {
  const publish = (expected: number) => async (tx: ActorTransaction) =>
    (
      await tx.query<{ version: number }>(
        "SELECT version FROM app.publish_assignment_rubric($1, $2, $3::jsonb)",
        [
          assignmentId,
          expected,
          JSON.stringify([
            {
              id: "tema",
              title: "Izmišljena tema",
              levels: ["Slabo", "Dobro", "Izvrsno"].map((label) => ({ label, descriptor: "" })),
            },
          ]),
        ],
      )
    ).rows[0]!.version;
  /** `version` null: a client that names none. */
  const gradeBy = (document: string, version: number | null) => async (tx: ActorTransaction) =>
    (
      await tx.query<{ created: boolean }>(
        version === null
          ? "SELECT collaboration.put_work_grade($1, '4', NULL, false) AS created"
          : "SELECT collaboration.put_work_grade_for_rubric($1, $2, false, NULL, NULL, '4', NULL, false, true, NULL, NULL) AS created",
        version === null ? [document] : [document, version],
      )
    ).rows[0]!.created;
  const versions = async (document: string) =>
    (
      await admin.query<{ version: number }>(
        "SELECT rubric_version AS version FROM collaboration.work_grade WHERE document_id = $1 ORDER BY recorded_at",
        [document],
      )
    ).rows.map(({ version }) => version);

  it("grade first: the new version waits, and the grade keeps the version it was given by", async () => {
    const document = documents.mila;
    await firstSubmission("mila");
    const grading = hold(people.vesna.token, gradeBy(document, 0));
    let publishing: ReturnType<typeof settle<number>>;
    try {
      expect(await grading.answered).toBe(true);
      publishing = settle(withActor(people.vesna.token, publish(0)));
      await waitForBlocked("publish_assignment_rubric");
    } finally {
      grading.release();
    }
    await grading.done;
    expect(await publishing).toEqual({ value: 1, code: null });
    expect(await versions(document)).toEqual([0]);
  });

  it.each([
    { what: "a named old version conflicts", named: 1, outcome: { value: null, code: "ZD409" } },
    {
      what: "no named version takes the new one",
      named: null,
      outcome: { value: true, code: null },
    },
  ])("new version first: $what", async ({ named, outcome }) => {
    const document = documents.tara;
    if (named !== null) await firstSubmission("tara");
    const before = named ?? 2;
    const change = hold(people.vesna.token, publish(before));
    let grading: ReturnType<typeof settle<boolean>>;
    try {
      expect(await change.answered).toBe(before + 1);
      grading = settle(withActor(people.vesna.token, gradeBy(document, named)));
      await waitForBlocked("put_work_grade");
    } finally {
      change.release();
    }
    await change.done;
    expect(await grading).toEqual(outcome);
    expect(await versions(document)).toEqual(named === null ? [before + 1] : []);
  });
});

// R-4 (20261231120000): what a student explained is locked with the submission.
describe("an explanation of an event against the submission of the work", () => {
  const explained = async (student: Student) =>
    (
      await admin.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM evidence.event_explanation WHERE institution_id = $1 AND student_id = $2",
        [institutionId, people[student].id],
      )
    ).rows[0]!.count;

  it("submission first: the explanation waits on the document, then is refused and not written", async () => {
    const { token } = people.zora;
    const change = hold(token, submit(documents.zora));
    let explaining: ReturnType<typeof settle<string>>;
    try {
      expect(await change.answered).toEqual(["requested", "recorded"]);
      explaining = settle(withActor(token, explain(documents.zora)));
      await waitForBlocked("add_work_event_explanation");
    } finally {
      change.release();
    }
    await change.done;
    expect(await explaining).toEqual({ value: null, code: "ZD409" });
    expect(await explained("zora")).toBe(0);
  });

  it("explanation first: the submission waits for it, and both are written", async () => {
    const { token } = people.sara;
    const change = hold(token, explain(documents.sara));
    let submitting: ReturnType<typeof settle<string[]>>;
    try {
      expect(await change.answered).toBe("pastes/0");
      submitting = settle(withActor(token, submit(documents.sara)));
      await waitForBlocked("submission");
    } finally {
      change.release();
    }
    await change.done;
    expect(await submitting).toEqual({ value: ["requested", "recorded"], code: null });
    expect(await explained("sara")).toBe(1);
  });
});
