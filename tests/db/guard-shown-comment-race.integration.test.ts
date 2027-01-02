import { createHash, randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor, type ActorTransaction } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// ARH-C1: a teacher's comment holds only for the text the teacher was shown. pgTAP
// (db/main/tests/427) runs in one transaction and cannot race two calls, so here two real
// connections do, with the two calls the comments route makes in one transaction. A submitted
// text is guarded by the lock on the document until the comment is committed. A private draft
// cannot be commented on, and rejecting a comment must not block editing. All people, courses,
// text and hashes are synthetic and removed with their test institution. Loopback only.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The shown comment race test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const applicationName = `it_shown_comment_${suffix}`;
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
const names = ["vesna", "marko", "ana", "dora", "iva", "luka", "petra"] as const;
const teachers: readonly string[] = ["vesna", "marko"];
type Name = (typeof names)[number];
const people = Object.fromEntries(
  names.map((name) => [name, { id: randomUUID(), token: randomBytes(32).toString("base64url") }]),
) as Record<Name, { id: string; token: string }>;
// Ana's submission and Dora's draft change before the comment, Iva's and Luka's after it.
// Marko stops teaching while his comment on Petra's submission waits.
const documents = {
  ana: `doc-ana-${suffix}`,
  dora: `doc-dora-${suffix}`,
  iva: `doc-iva-${suffix}`,
  luka: `doc-luka-${suffix}`,
  petra: `doc-petra-${suffix}`,
} as const;
type Student = keyof typeof documents;
const TEXT = `{"nodes":[{"children":[{"text":"Izmisljeni tekst ${suffix}.","type":"text"}],"id":"00000000-0000-4000-8000-000000000001","type":"paragraph"}],"schemaVersion":1}`;
const HASH = createHash("sha256").update(TEXT, "utf8").digest("hex");

const NEW_TEXT = TEXT.replace("Izmisljeni", "Promijenjeni");
const NEW_HASH = createHash("sha256").update(NEW_TEXT, "utf8").digest("hex");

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

const publish =
  (document: string, previous: string | null, text: string) => async (tx: ActorTransaction) =>
    (
      await tx.query<{ outcome: string; token: string }>(
        "SELECT outcome, write_token AS token FROM collaboration.publish_live_state($1, $2::uuid, $3)",
        [document, previous, text],
      )
    ).rows[0]!;
/** The comment as the route writes it: the check of the shown text, then the thread. */
const comment =
  (document: string, submitted: boolean, hash = HASH) =>
  async (tx: ActorTransaction) => {
    const { rows } = await tx.query<{ matched: boolean }>(
      "SELECT collaboration.guard_shown_comment($1, 1, $2, $3) AS matched",
      [document, submitted, hash],
    );
    await tx.query(
      "SELECT collaboration.create_revision_comment($1, 'Izmišljeni komentar.', NULL, 1)",
      [document],
    );
    return rows[0]!.matched;
  };

const discussion = async (document: string) =>
  (
    await admin.query<{ threads: number; comments: number }>(
      `SELECT count(DISTINCT t.id)::int AS threads, count(c.id)::int AS comments
         FROM collaboration.comment_thread t LEFT JOIN collaboration.comment c ON c.thread_id = t.id
        WHERE t.document_id = $1`,
      [document],
    )
  ).rows[0]!;
/** Hands the work in for the first time and answers the submission the teacher is shown. */
async function firstSubmission(student: Student) {
  expect(await withActor(people[student].token, submit(documents[student]))).toEqual([
    "requested",
    "recorded",
  ]);
  const { rows } = await admin.query<{ id: string }>(
    `SELECT s.id FROM evidence.submission_request r
       JOIN evidence.submission s ON s.submission_request_id = r.id AND s.institution_id = r.institution_id
      WHERE r.document_id = $1`,
    [documents[student]],
  );
  return rows[0]!.id;
}
/** Publishes the saved text as the live state and answers its write token. */
async function firstLiveState(student: Student) {
  const live = await withActor(people[student].token, publish(documents[student], null, TEXT));
  expect(live.outcome).toBe("accepted");
  return live.token;
}

async function draftState(student: Student) {
  return withActor(
    people[student].token,
    async (tx) =>
      (
        await tx.query(
          "SELECT outcome, body, content_hash AS hash FROM collaboration.read_live_state($1, NULL)",
          [documents[student]],
        )
      ).rows[0],
  );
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
      `it-shown-comment-${suffix}`,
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
      "collaboration.comment",
      "collaboration.comment_thread",
      "collaboration.live_state",
      "audit.access_log",
      "evidence.submission_return",
      "evidence.submission",
      "evidence.submission_request_contents",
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

describe("a comment against a change of the shown text, over two real connections", () => {
  it("return first: the comment waits on the document, then conflicts and writes nothing", async () => {
    const document = documents.ana;
    const shown = await firstSubmission("ana");
    const change = hold(people.vesna.token, returnWork(document, shown));
    let commenting: ReturnType<typeof settle<boolean>>;
    try {
      expect(await change.answered).toBe("returned");
      commenting = settle(withActor(people.vesna.token, comment(document, true)));
      await waitForBlocked("guard_shown_comment");
    } finally {
      change.release();
    }
    await change.done;
    // The comparison must see the commit it waited for, not its older snapshot.
    expect(await commenting).toEqual({ value: null, code: "ZD409" });
    expect(await discussion(document)).toEqual({ threads: 0, comments: 0 });
  });

  it("private draft edit first: the comment is refused while the edit is still in flight", async () => {
    const document = documents.dora;
    const token = await firstLiveState("dora");
    const change = hold(people.dora.token, publish(document, token, NEW_TEXT));
    try {
      expect(await change.answered).toMatchObject({ outcome: "accepted" });
      const commenting = await settle(
        withActor(people.vesna.token, async (tx) => {
          await tx.query("SELECT pg_catalog.set_config('statement_timeout', '4s', true)");
          return comment(document, false)(tx);
        }),
      );
      expect(commenting).toEqual({ value: null, code: "ZD409" });
      expect(await discussion(document)).toEqual({ threads: 0, comments: 0 });
    } finally {
      change.release();
    }
    await change.done;
    expect(await draftState("dora")).toEqual({ outcome: "state", body: NEW_TEXT, hash: NEW_HASH });
    expect(await settle(withActor(people.vesna.token, comment(document, false, NEW_HASH)))).toEqual(
      {
        value: null,
        code: "ZD409",
      },
    );
    expect(await discussion(document)).toEqual({ threads: 0, comments: 0 });
  });

  it("comment first: the return waits on the document, and the comment stays", async () => {
    const document = documents.iva;
    const shown = await firstSubmission("iva");
    const commenting = hold(people.vesna.token, comment(document, true));
    let returning: ReturnType<typeof settle<string>>;
    try {
      expect(await commenting.answered).toBe(true);
      returning = settle(withActor(people.vesna.token, returnWork(document, shown)));
      await waitForBlocked("return_work_for_revision");
    } finally {
      commenting.release();
    }
    await commenting.done;
    expect(await returning).toEqual({ value: "returned", code: null });
    expect(await discussion(document)).toEqual({ threads: 1, comments: 1 });
    // A later review of the already returned submission has no concurrent transition.
    expect(await withActor(people.vesna.token, comment(document, true))).toBe(true);
    expect(await discussion(document)).toEqual({ threads: 2, comments: 2 });
  });

  it("private draft comment first: the rejection does not block the student's edit", async () => {
    const document = documents.luka;
    const token = await firstLiveState("luka");
    const commenter = await app.connect();
    try {
      await commenter.query("BEGIN");
      await commenter.query("SELECT pg_catalog.set_config('app.session_token_hash', $1, true)", [
        createHash("sha256").update(people.vesna.token, "utf8").digest("hex"),
      ]);
      // Like the route, stop at the guard on rejection. Retain the application transaction
      // until the concurrent owner edit completes, using a savepoint for the failed statement.
      await commenter.query("SAVEPOINT rejected_comment");
      await expect(
        commenter.query("SELECT collaboration.guard_shown_comment($1, 1, false, $2)", [
          document,
          HASH,
        ]),
      ).rejects.toMatchObject({ code: "ZD409" });
      await commenter.query("ROLLBACK TO SAVEPOINT rejected_comment");
      const publishing = await withActor(people.luka.token, async (tx) => {
        await tx.query("SELECT pg_catalog.set_config('statement_timeout', '4s', true)");
        return publish(document, token, NEW_TEXT)(tx);
      });
      expect(publishing.outcome).toBe("accepted");
      expect(await discussion(document)).toEqual({ threads: 0, comments: 0 });
    } finally {
      try {
        await commenter.query("ROLLBACK");
      } finally {
        commenter.release();
      }
    }
    expect(await draftState("luka")).toEqual({ outcome: "state", body: NEW_TEXT, hash: NEW_HASH });
    expect(await discussion(document)).toEqual({ threads: 0, comments: 0 });
  });

  it("a teacher whose relation ends while the comment waits writes nothing", async () => {
    const document = documents.petra;
    await firstSubmission("petra");
    const client = await admin.connect();
    let commenting: ReturnType<typeof settle<boolean>>;
    try {
      await client.query("BEGIN");
      await client.query("SELECT 1 FROM evidence.document WHERE id = $1 FOR UPDATE", [document]);
      const ended = await client.query(
        "UPDATE institution.course_member SET member_to = now() WHERE course_id = $1 AND user_id = $2",
        [courseId, people.marko.id],
      );
      expect(ended.rowCount).toBe(1);
      commenting = settle(withActor(people.marko.token, comment(document, true)));
      await waitForBlocked("guard_shown_comment");
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    expect(await commenting).toEqual({ value: null, code: "ZD403" });
    expect(await discussion(document)).toEqual({ threads: 0, comments: 0 });
  });
});
