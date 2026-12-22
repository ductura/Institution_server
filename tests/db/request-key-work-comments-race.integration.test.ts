import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor, type ActorTransaction } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// ARH-S9b: a comment, reply, suggestion, revision request, voice comment or revision plan sent twice
// at once is written once. pgTAP (db/main/tests/461 and 462) runs in one transaction and cannot race
// two calls, so here two real connections do: the second request with the key arrives while the first
// is still open and waits. Every person, course and text is invented; random ids of one random
// institution, removed afterwards. Loopback only.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The work comment key race test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const applicationName = `it_work_comment_key_${suffix}`;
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
const documentId = `doc-ana-${suffix}`;
const person = () => ({ id: randomUUID(), token: randomBytes(32).toString("base64url") });
const people = { vesna: person(), ana: person() };
type Name = keyof typeof people;

const ANCHOR = JSON.stringify({
  nodeId: "0f0e0d0c-0b0a-4000-8000-000000000001",
  quote: "prvi odlomak",
  prefix: "",
  suffix: " teksta",
  startHint: 0,
  endHint: 12,
});
let threadId = "";
let baseHash = "";

type Send = (tx: ActorTransaction, key: string, text: string) => Promise<string>;
/** `call` is the function that waits; `refusal` is the answer to one who left the course. */
type Write = {
  name: string;
  from: Name;
  call: string;
  table: string;
  refusal: "ZD403" | "ZD404";
  run: Send;
};
const answer = async (tx: ActorTransaction, sql: string, values: unknown[]) =>
  (await tx.query<{ id: string | null }>(sql, values)).rows[0]!.id;

/** One statement writes and records; $1 is the key and $2 the text. */
const inOneCall =
  (sql: string, more: () => unknown[]): Send =>
  async (tx, key, text) =>
    (await answer(tx, sql, [key, text, ...more()]))!;
/** The key first, then the function without a key ($1 is the text), then its outcome. */
const aroundTheWrite =
  (action: string, sql: string, more: () => unknown[]): Send =>
  async (tx, key, text) => {
    const first = await answer(
      tx,
      "SELECT outcome_id AS id FROM collaboration.take_work_request_key($1, $2, $3, jsonb_build_object('text', $4::text))",
      [action, documentId, key, text],
    );
    if (first !== null) return first;
    const id = (await answer(tx, sql, [text, ...more()]))!;
    await tx.query("SELECT collaboration.record_work_request_key($1, $2, $3, $4)", [
      action,
      documentId,
      key,
      id,
    ]);
    return id;
  };

/** Every action answers the id of what it wrote. */
const WRITES: Write[] = [
  {
    name: "a comment",
    from: "ana",
    call: "take_work_request_key",
    table: "collaboration.comment_thread",
    refusal: "ZD403",
    run: aroundTheWrite(
      "collaboration.comments.create",
      "SELECT collaboration.create_comment($2, $1, $3::jsonb) AS id",
      () => [documentId, ANCHOR],
    ),
  },
  {
    name: "a placed comment",
    from: "vesna",
    call: "take_work_request_key",
    table: "collaboration.comment_thread",
    refusal: "ZD403",
    run: aroundTheWrite(
      "collaboration.placed-comment",
      "SELECT collaboration.create_comment($2, $1, $3::jsonb) AS id",
      () => [documentId, ANCHOR],
    ),
  },
  {
    name: "a suggestion",
    from: "vesna",
    call: "take_work_request_key",
    table: "collaboration.suggestion",
    refusal: "ZD404",
    run: aroundTheWrite(
      "collaboration.suggestions",
      "SELECT collaboration.create_suggestion($2, $3::jsonb, $1, $4) AS id",
      () => [documentId, ANCHOR, baseHash],
    ),
  },
  {
    name: "a reply",
    from: "ana",
    call: "reply_comment_with_key",
    table: "collaboration.comment",
    refusal: "ZD403",
    run: inOneCall("SELECT collaboration.reply_comment_with_key($3, $1, $2) AS id", () => [
      threadId,
    ]),
  },
  {
    name: "a revision request",
    from: "vesna",
    call: "create_revision_request_with_key",
    table: "collaboration.revision_request",
    refusal: "ZD403",
    run: inOneCall(
      "SELECT request_id AS id FROM collaboration.create_revision_request_with_key($3, $1, $4::jsonb, $2, 0, NULL)",
      () => [documentId, ANCHOR],
    ),
  },
  {
    name: "a voice comment",
    from: "vesna",
    call: "create_voice_comment_with_key",
    table: "collaboration.voice_comment",
    refusal: "ZD403",
    // The text stands for the recording: its length is the duration.
    run: inOneCall(
      `SELECT voice_comment_id AS id FROM collaboration.create_voice_comment_with_key(
         $3, $1, $4::jsonb, decode('1a45dfa3' || repeat('ab', 16), 'hex'), 'audio/webm', 1000 + length($2))`,
      () => [documentId, ANCHOR],
    ),
  },
  {
    name: "a revision plan",
    from: "vesna",
    call: "create_revision_plan_with_key",
    table: "collaboration.revision_plan",
    refusal: "ZD403",
    run: inOneCall(
      `SELECT plan_id AS id FROM collaboration.create_revision_plan_with_key(
         $3, $1, 1, jsonb_build_array(jsonb_build_object('text', $2::text)))`,
      () => [documentId],
    ),
  },
  {
    name: "a marked revision plan",
    from: "vesna",
    call: "create_marked_revision_plan_with_key",
    table: "collaboration.revision_plan",
    refusal: "ZD403",
    run: inOneCall(
      `SELECT plan_id AS id FROM collaboration.create_marked_revision_plan_with_key(
         $3, $1, 1, jsonb_build_array(
           jsonb_build_object('text', $2::text, 'label', 'content', 'priority', 'required')))`,
      () => [documentId],
    ),
  },
];

const send = (write: Write, key: string, text: string) => (tx: ActorTransaction) =>
  write.run(tx, key, text);
const written = async ({ table }: Write) =>
  (
    await admin.query<{ id: string }>(`SELECT id FROM ${table} WHERE institution_id = $1`, [
      institutionId,
    ])
  ).rows.map(({ id }) => id);

/** Waits until a call of `name` is in PostgreSQL and blocked by another transaction. */
async function waitForBlocked(name: string, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await admin.query<{ blocked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_stat_activity a
          WHERE a.application_name = $1 AND a.state = 'active' AND a.query ILIKE $2
            AND a.wait_event_type = 'Lock' AND cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0
       ) AS blocked`,
      [applicationName, `%${name}%`],
    );
    if (result.rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`The call ${name} did not reach PostgreSQL and wait on another transaction.`);
}

const settle = (promise: Promise<string>) =>
  promise.then(
    (id) => ({ id, code: null as string | null }),
    (error: { code?: string }) => ({ id: null, code: error.code ?? "no code" }),
  );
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

/** The second request arrives while the first is open; `meanwhile` runs while it waits. */
async function race(
  write: Write,
  second: string,
  how: "commit" | "rollback",
  meanwhile = async () => {},
) {
  const { token } = people[write.from];
  const key = randomUUID();
  const first = hold(token, send(write, key, "Izmisljeni tekst."));
  let repeating: ReturnType<typeof settle>;
  try {
    await first.answered;
    repeating = settle(withActor(token, send(write, key, second)));
    await waitForBlocked(write.call);
    await meanwhile();
  } finally {
    first.end(how);
  }
  let id: string | null = null;
  if (how === "commit") id = await first.done;
  else await expect(first.done).rejects.toBe(ROLLED_BACK);
  return { first: id, outcome: await repeating };
}

beforeAll(async () => {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET CONSTRAINTS ALL DEFERRED");
    await client.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      institutionId,
      `it-work-comment-key-${suffix}`,
    ]);
    for (const [name, { id, token }] of Object.entries(people)) {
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
    await client.query(
      `INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at)
       VALUES ($1, $2, 'teacher', now())`,
      [institutionId, people.vesna.id],
    );
    await client.query(
      `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
       VALUES ($1, $2, $3, '2026/2027', 'partially_allowed', $4)`,
      [courseId, institutionId, `Izmisljeni kolegij ${suffix}`, people.vesna.id],
    );
    await client.query(
      `INSERT INTO institution.course_member (course_id, institution_id, user_id, role)
       VALUES ($1, $2, $3, 'teacher'), ($1, $2, $4, 'student')`,
      [courseId, institutionId, people.vesna.id, people.ana.id],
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
    await client.query(
      `INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
       VALUES ($1, 1, $2, $3)`,
      [assignmentId, people.ana.id, institutionId],
    );
    await client.query(
      "INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES ($1, $2, $3, $4)",
      [`project-${suffix}`, institutionId, assignmentId, people.ana.id],
    );
    await client.query(
      `INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision, current_content_hash)
       VALUES ($1, $2, $3, $4, 1, $5)`,
      [documentId, institutionId, `project-${suffix}`, people.ana.id, "a".repeat(64)],
    );
    await client.query(
      `INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
       VALUES ($1, $2, 0, NULL, $3, $4), ($1, $2, 1, 0, $3, $4)`,
      [documentId, institutionId, people.ana.id, "a".repeat(64)],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

// The thread that is answered and the text a suggestion is made on.
beforeAll(async () => {
  await withActor(people.ana.token, async (tx) => {
    threadId = (await answer(tx, "SELECT collaboration.create_comment($1, $2, $3::jsonb) AS id", [
      documentId,
      "Izmisljeni komentar.",
      ANCHOR,
    ]))!;
    await tx.query("SELECT * FROM collaboration.publish_live_state($1, NULL, $2::text)", [
      documentId,
      JSON.stringify({ nodes: [], schemaVersion: 1, synthetic: "izmisljeni tekst" }),
    ]);
  });
  const state = await admin.query<{ hash: string }>(
    "SELECT content_hash AS hash FROM collaboration.live_state WHERE document_id = $1",
    [documentId],
  );
  baseHash = state.rows[0]!.hash;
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
    await client.query("DELETE FROM institution.assignment_version WHERE assignment_id = $1", [
      assignmentId,
    ]);
    for (const table of [
      "institution.request_key",
      "institution.notification",
      "collaboration.revision_plan_step",
      "collaboration.revision_plan_mark",
      "collaboration.revision_plan_review",
      "collaboration.revision_plan_item",
      "collaboration.revision_plan",
      "collaboration.revision_request_version",
      "collaboration.revision_request",
      "collaboration.voice_comment",
      "collaboration.suggestion",
      "collaboration.comment",
      "collaboration.comment_thread_place",
      "collaboration.comment_thread",
      "collaboration.live_state",
      "audit.teacher_role_event",
      "audit.access_log",
      "evidence.document_revision",
      "evidence.document",
      "evidence.project",
      "institution.notice_acknowledgment",
      "institution.assignment",
      "institution.course_member",
      "institution.course",
      "institution.institution_role",
      "identity.session",
      "identity.user_account",
    ])
      await client.query(`DELETE FROM ${table} WHERE institution_id = $1`, [institutionId]);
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

describe.each(WRITES)("$name over two real connections", (write) => {
  it("writes once when the same request is sent twice at once", async () => {
    const before = await written(write);
    const { first, outcome } = await race(write, "Izmisljeni tekst.", "commit");
    expect(outcome).toEqual({ id: first, code: null });
    expect(await written(write)).toHaveLength(before.length + 1);
  });

  it("refuses another text under the key once the first one is written", async () => {
    const before = await written(write);
    const { outcome } = await race(write, "Drugi tekst.", "commit");
    expect(outcome).toEqual({ id: null, code: "ZD409" });
    expect(await written(write)).toHaveLength(before.length + 1);
  });

  it("writes the second request when the first one is rolled back", async () => {
    const before = await written(write);
    const { outcome } = await race(write, "Drugi tekst.", "rollback");
    expect(outcome.code).toBeNull();
    expect((await written(write)).filter((id) => !before.includes(id))).toEqual([outcome.id]);
  });
});

describe("access that ends while the repeat waits", () => {
  const setMemberTo = (write: Write, ended: boolean) =>
    admin.query(
      `UPDATE institution.course_member SET member_to = CASE WHEN $3 THEN now() END
        WHERE course_id = $1 AND user_id = $2`,
      [courseId, people[write.from].id, ended],
    );

  it.each(WRITES)("$name refuses $from who left the course", async (write) => {
    try {
      const { first, outcome } = await race(write, "Izmisljeni tekst.", "commit", async () => {
        expect((await setMemberTo(write, true)).rowCount).toBe(1);
      });
      expect(first).not.toBeNull();
      expect(outcome).toEqual({ id: null, code: write.refusal });
    } finally {
      await setMemberTo(write, false);
    }
  });
});
