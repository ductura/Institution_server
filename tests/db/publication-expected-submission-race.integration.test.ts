import { createHash, randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor, type ActorTransaction } from "../../server/database/index.ts";
import { createWorkConclusions } from "../../server/database/work-conclusion/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// ARH-C1: what a teacher publishes and decides holds only for what the teacher was shown. pgTAP
// (db/main/tests/428, 302) runs in one transaction and cannot race two calls, so here two real
// connections do: while the publication waits, the work is returned and handed in again; while a
// mark for a work without a submission waits, the work is handed in; while a decision on a
// milestone waits, the milestone is sent with another version. The submission the teacher saw is
// live in the snapshot the call started with and is not live once it holds the lock.
// Every person, course, text and hash is invented; random ids of one random institution, removed
// afterwards. Loopback only.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The publication race test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const applicationName = `it_publication_${suffix}`;
const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 2 });
const app = new pg.Pool({
  connectionString: process.env.APP_DATABASE_URL,
  max: 4,
  application_name: applicationName,
});
const withActor = createWithActor(app);
const conclusions = createWorkConclusions(withActor);

const institutionId = randomUUID();
const courseId = randomUUID();
const assignmentId = randomUUID();
const names = ["vesna", "ana", "dora", "iva", "luka", "petra", "nika", "marta", "tena"] as const;
const teachers: readonly string[] = ["vesna"];
type Name = (typeof names)[number];
const people = Object.fromEntries(
  names.map((name) => [name, { id: randomUUID(), token: randomBytes(32).toString("base64url") }]),
) as Record<Name, { id: string; token: string }>;
// One work for each publication, Petra's for the mark, Nika's for the milestones,
// Marta's and Tena's for the guard of the other actions (hold_shown_submission).
const documents = {
  ana: `doc-ana-${suffix}`,
  dora: `doc-dora-${suffix}`,
  iva: `doc-iva-${suffix}`,
  luka: `doc-luka-${suffix}`,
  petra: `doc-petra-${suffix}`,
  nika: `doc-nika-${suffix}`,
  marta: `doc-marta-${suffix}`,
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
type Call = (document: string, submissionId: string) => readonly [string, unknown[]];
const publications = [
  {
    what: "assessment",
    student: "ana",
    call: (document, submission) => [
      "SELECT id FROM collaboration.publish_assessment_for_submission($1, $2::uuid, 0, '[]', 'Izmišljeno.')",
      [document, submission],
    ],
  },
  {
    what: "drafts of several works",
    student: "dora",
    call: (document, submission) => [
      "SELECT id FROM collaboration.publish_assessment_drafts_for_submissions($1::uuid, 0, $2::jsonb, $3::uuid[])",
      [
        assignmentId,
        JSON.stringify([{ documentId: document, feedback: "Izmišljeno." }]),
        [submission],
      ],
    ],
  },
  {
    what: "closing review",
    student: "iva",
    call: (document, submission) => [
      "SELECT 1 FROM collaboration.publish_work_conclusion_for_submission($1, $2::uuid)",
      [document, submission],
    ],
  },
  {
    what: "package of the closing review",
    student: "luka",
    call: (document, submission) => [
      "SELECT 1 FROM collaboration.publish_work_conclusion_package_for_submission($1, $2::uuid, (SELECT draft_rev FROM collaboration.teacher_work_conclusion_package($1)))",
      [document, submission],
    ],
  },
] as const satisfies readonly { what: string; student: Student; call: Call }[];
const query =
  ([sql, values]: ReturnType<Call>) =>
  async (tx: ActorTransaction) =>
    (await tx.query(sql, [...values])).rows.length;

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
    await admin.query<{ published: number; marks: number }>(
      `SELECT ((SELECT count(*) FROM collaboration.assessment_publication WHERE document_id = $1)
               + (SELECT count(*) FROM collaboration.work_conclusion_publication WHERE document_id = $1))::int AS published,
              (SELECT count(*)::int FROM collaboration.work_rubric_level WHERE document_id = $1) AS marks`,
      [document],
    )
  ).rows[0]!;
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
      `it-publication-${suffix}`,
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
    for (const teacher of ["vesna"] as const)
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
    const tables = await client.query<{ name: string }>(
      `SELECT format('%I.%I', c.table_schema, c.table_name) AS name
         FROM information_schema.columns c
         JOIN information_schema.tables t USING (table_schema, table_name)
        WHERE c.column_name = 'institution_id' AND c.data_type = 'uuid' AND t.table_type = 'BASE TABLE'
          AND c.table_schema IN ('institution', 'identity', 'evidence', 'audit', 'collaboration')`,
    );
    for (const { name } of tables.rows)
      await client.query(`DELETE FROM ${name} WHERE institution_id = $1`, [institutionId]);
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

describe("a publication against a new submission, over two real connections", () => {
  it.each(publications)(
    "new submission first: the $what waits, then conflicts and publishes nothing",
    async ({ student, call }) => {
      const document = documents[student];
      const shown = await firstSubmission(student);
      await withActor(people.vesna.token, (tx) =>
        tx.query("SELECT collaboration.save_work_conclusion_draft($1, 'Izmišljeni osvrt.')", [
          document,
        ]),
      );
      const change = hold(people.vesna.token, returnAndResubmit(student, shown));
      let publishing: ReturnType<typeof settle<number>>;
      try {
        expect(await change.answered).toEqual(["returned", "requested", "recorded"]);
        publishing = settle(withActor(people.vesna.token, query(call(document, shown))));
        await waitForBlocked("_for_submission");
      } finally {
        change.release();
      }
      await change.done;
      expect(await publishing).toEqual({ value: null, code: "ZD409" });
      expect(await stored(document)).toEqual({ published: 0, marks: 0 });
      // The submission the teacher is shown now takes the publication.
      const [, current] = await submissions(document);
      expect(await withActor(people.vesna.token, query(call(document, current!)))).toBe(1);
      expect(await stored(document)).toEqual({ published: 1, marks: 0 });
    },
  );

  it("submission first: a mark for a work without one waits, then conflicts and writes nothing", async () => {
    const document = documents.petra;
    const mark = (level: number) =>
      query([
        "SELECT level FROM collaboration.save_work_rubric_mark_for_submission($1, NULL, 'topic', $2::smallint, NULL)",
        [document, level],
      ]);
    expect(await withActor(people.vesna.token, mark(1))).toBe(1);
    const submitting = hold(people.petra.token, submit(document));
    let marking: ReturnType<typeof settle<number>>;
    try {
      expect(await submitting.answered).toEqual(["requested", "recorded"]);
      marking = settle(withActor(people.vesna.token, mark(2)));
      await waitForBlocked("save_work_rubric_mark_for_submission");
    } finally {
      submitting.release();
    }
    await submitting.done;
    expect(await marking).toEqual({ value: null, code: "ZD409" });
    expect(
      (
        await admin.query(
          "SELECT level FROM collaboration.work_rubric_level WHERE document_id = $1",
          [document],
        )
      ).rows,
    ).toEqual([{ level: 1 }]);
  });

  // The draft of the closing review stands for every action behind the guard: the guard runs first
  // in the transaction of each (server/database/shown-submission).
  const draftText = async (document: string) =>
    (
      await admin.query<{ body: string }>(
        "SELECT body FROM collaboration.work_conclusion_draft WHERE document_id = $1",
        [document],
      )
    ).rows.map(({ body }) => body);
  const saveDraft = (document: string, text: string, shown: string | null) =>
    conclusions.saveDraft(people.vesna.token, document, text, shown);

  it("new submission first: a guarded action waits, then conflicts and writes nothing", async () => {
    const document = documents.marta;
    const shown = await firstSubmission("marta");
    expect(await saveDraft(document, "Izmišljeno prvo.", shown)).toMatchObject({ status: "ok" });
    const change = hold(people.vesna.token, returnAndResubmit("marta", shown));
    let saving: ReturnType<typeof saveDraft>;
    try {
      expect(await change.answered).toEqual(["returned", "requested", "recorded"]);
      saving = saveDraft(document, "Izmišljeno drugo.", shown);
      await waitForBlocked("hold_shown_submission");
    } finally {
      change.release();
    }
    await change.done;
    expect(await saving).toEqual({ status: "conflict" });
    expect(await draftText(document)).toEqual(["Izmišljeno prvo."]);
    const [, current] = await submissions(document);
    expect(await saveDraft(document, "Izmišljeno drugo.", current!)).toMatchObject({
      status: "ok",
    });
    expect(await draftText(document)).toEqual(["Izmišljeno drugo."]);
  });

  it("no submission shown: a first one waits for the action, and the next action conflicts", async () => {
    const document = documents.tena;
    const acting = hold(people.vesna.token, (tx) =>
      createWorkConclusions((_token, run) => run(tx)).saveDraft(
        people.vesna.token,
        document,
        "Izmišljeno prvo.",
        null,
      ),
    );
    let submitting: ReturnType<typeof firstSubmission>;
    try {
      expect(await acting.answered).toMatchObject({ status: "ok" });
      submitting = firstSubmission("tena");
      await waitForBlocked("app.request_submission");
      expect(await submissions(document)).toEqual([]);
    } finally {
      acting.release();
    }
    await acting.done;
    await submitting;
    expect(await saveDraft(document, "Izmišljeno drugo.", null)).toEqual({ status: "conflict" });
    expect(await draftText(document)).toEqual(["Izmišljeno prvo."]);
  });

  it("first submission arriving: an action for no submission waits, then conflicts", async () => {
    const document = documents.luka;
    const [, live] = await submissions(document);
    await withActor(people.vesna.token, returnWork(document, live!));
    const before = await draftText(document);
    const submitting = hold(people.luka.token, submit(document));
    let saving: ReturnType<typeof saveDraft>;
    try {
      expect(await submitting.answered).toEqual(["requested", "recorded"]);
      saving = saveDraft(document, "Izmišljeno za nepredano.", null);
      await waitForBlocked("hold_shown_submission");
    } finally {
      submitting.release();
    }
    await submitting.done;
    expect(await saving).toEqual({ status: "conflict" });
    expect(await draftText(document)).toEqual(before);
  });

  it.each([
    {
      name: "approve_work_milestone_for_revision",
      sql: "SELECT state FROM app.approve_work_milestone_for_revision($1, $2, $3, NULL)",
    },
    {
      name: "request_work_milestone_revision_for_revision",
      sql: "SELECT state FROM app.request_work_milestone_revision_for_revision($1, $2, $3, 'Doradi.', NULL)",
    },
  ])("$name waits for another version of the milestone, then conflicts", async ({ name, sql }) => {
    const document = documents.nika;
    const milestone = randomUUID();
    await admin.query(
      `INSERT INTO institution.work_milestone (id, institution_id, assignment_id, position, title)
       SELECT $1, $2, $3, coalesce(max(position), 0) + 1, 'Izmišljena etapa'
         FROM institution.work_milestone WHERE assignment_id = $3`,
      [milestone, institutionId, assignmentId],
    );
    await withActor(people.nika.token, (tx) =>
      tx.query("SELECT app.submit_work_milestone($1, $2)", [document, milestone]),
    );
    const sent = async () =>
      (
        await admin.query<{ state: string; revision: number }>(
          "SELECT state, submitted_revision::int AS revision FROM institution.work_milestone_progress WHERE milestone_id = $1",
          [milestone],
        )
      ).rows[0]!;
    const { revision: shown } = await sent();
    const sending = await admin.connect();
    let deciding: ReturnType<typeof settle<number>>;
    try {
      await sending.query("BEGIN");
      await sending.query(
        "UPDATE institution.work_milestone_progress SET submitted_revision = $2 WHERE milestone_id = $1",
        [milestone, shown + 1],
      );
      deciding = settle(withActor(people.vesna.token, query([sql, [document, milestone, shown]])));
      try {
        await waitForBlocked(name);
      } finally {
        await sending.query("COMMIT");
      }
    } finally {
      sending.release();
    }
    expect(await deciding).toEqual({ value: null, code: "ZD409" });
    expect(await sent()).toEqual({ state: "submitted", revision: shown + 1 });
    expect(
      await withActor(people.vesna.token, query([sql, [document, milestone, shown + 1]])),
    ).toBe(1);
  });
});
