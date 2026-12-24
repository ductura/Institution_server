import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor, type ActorTransaction } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// ARH-S9b: an entry of the student's work sent twice at once is written once. pgTAP
// (db/main/tests/450) runs in one transaction and cannot race two calls, so here two real
// connections do: the second request arrives while the first is still open and waits. The shared key
// stands behind six of the actions, the row's own key behind the record from Word, and the id of
// the import or the version behind the rest. Every person, course and text is invented; random ids
// of one random institution, removed afterwards. Loopback only.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The evidence key race test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const applicationName = `it_evidence_key_${suffix}`;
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
const mentorshipId = randomUUID();
const mentoredAssignmentId = randomUUID();
const milestoneId = randomUUID();
const documentId = `doc-ana-${suffix}`;
const mentoredDocumentId = `doc-mentored-${suffix}`;
const sourceId = randomUUID();
const conversationId = randomUUID();
const requestId = randomUUID();
const answerId = randomUUID();
const linkHash = randomBytes(32).toString("hex");
const person = () => ({ id: randomUUID(), token: randomBytes(32).toString("base64url") });
const people = { vesna: person(), marko: person(), ana: person() };
type Name = keyof typeof people;

type Write = {
  from: Name;
  call: string;
  sql: string;
  values: unknown[];
  table: string;
  id: string;
};
/** The body of a version around the text $2. */
const BODY = `format('{"nodes":[{"children":[{"marks":[],"text":"%s","type":"text"}],"id":"n1","type":"paragraph"}],"schemaVersion":2,"sources":[]}', $2::text)`;
/** $1 is the key and $2 the text, which stands for the content; `answer` is what the caller gets. */
const WRITES: Write[] = [
  {
    from: "ana",
    call: "add_submission_note_with_key",
    sql: "SELECT n::text AS answer FROM app.add_submission_note_with_key($3, $1, $2) n",
    values: [assignmentId],
    table: "evidence.submission_note",
    id: "id",
  },
  {
    from: "ana",
    call: "add_source_proof_with_key",
    sql: `SELECT p::text AS answer
            FROM institution.add_source_proof_with_key($3, $1, $4, '12', $2, decode('ffd8ffe000ffd9', 'hex')) p`,
    values: [assignmentId, sourceId],
    table: "institution.source_proof",
    id: "id",
  },
  {
    from: "ana",
    call: "create_ai_transfer_with_key",
    sql: "SELECT t::text AS answer FROM assistant.create_ai_transfer_with_key($3, $1, $4, $2) t",
    values: [documentId, answerId],
    table: "assistant.ai_transfer",
    id: "transfer_id",
  },
  {
    from: "ana",
    call: "work_origin_record_with_key",
    sql: "SELECT app.work_origin_record_with_key($3, $1, 'typed', length($2::text))::text AS answer",
    values: [documentId],
    table: "evidence.origin_change",
    id: "id",
  },
  {
    from: "ana",
    call: "input_rhythm_record_with_key",
    sql: "SELECT recorded::text AS answer FROM app.input_rhythm_record_with_key($3, $1, ARRAY[length($2::text)])",
    values: [documentId],
    table: "evidence.input_rhythm",
    id: "id",
  },
  {
    from: "marko",
    call: "add_work_milestone_with_key",
    sql: `SELECT string_agg(m::text, ';' ORDER BY m."position") AS answer
            FROM app.add_work_milestone_with_key($3, $1, $2, NULL, 'topic_text') m`,
    values: [mentoredDocumentId],
    table: "institution.work_milestone",
    id: "id",
  },
  {
    from: "ana",
    call: "addin_record_add_with_key",
    sql: "SELECT r::text AS answer FROM app.addin_record_add_with_key($3, $1, 'paste', NULL, NULL, length($2::text)) r",
    values: [linkHash],
    table: "institution.addin_record",
    id: "id",
  },
  {
    from: "ana",
    call: "prepare_import_once",
    sql: `WITH m AS (SELECT format('{"contentSha256":"%s","documentId":"%s","fileFormat":"docx","importId":"%s","importKind":"file-upload","manifestSchema":"ductus-import-manifest-v1","rawByteLength":48213,"rawSha256":"%s","traces":[]}',
                              repeat('2', 64), $3::text, $1::uuid, repeat('1', 64)) AS manifest)
          SELECT i::text AS answer FROM m, collaboration.prepare_import_once(
            $3, $1, m.manifest, encode(sha256(convert_to(m.manifest, 'UTF8')), 'hex'), $2) i`,
    values: [documentId],
    table: "collaboration.import_event",
    id: "import_id",
  },
  {
    from: "ana",
    call: "prepare_milestone_version_once",
    sql: `SELECT concat_ws(' ', v.outcome, v.prepared_at) AS answer
            FROM (SELECT ${BODY} AS body) c, collaboration.prepare_milestone_version_once(
              $3, $4, $1, 'docx', 4821, c.body, encode(sha256(convert_to(c.body, 'UTF8')), 'hex')) v`,
    values: [documentId, milestoneId],
    table: "collaboration.milestone_version",
    id: "version_id",
  },
  {
    from: "ana",
    call: "prepare_cloud_milestone_version_once",
    sql: `SELECT concat_ws(' ', v.outcome, v.prepared_at) AS answer
            FROM (SELECT ${BODY} AS body) c, collaboration.prepare_cloud_milestone_version_once(
              $3, $4, $1, 'docx', 4821, c.body, encode(sha256(convert_to(c.body, 'UTF8')), 'hex'),
              'google', '2026-11-20T21:03:00Z', NULL) v`,
    values: [documentId, milestoneId],
    table: "collaboration.milestone_version",
    id: "version_id",
  },
];

const send = (write: Write, key: string, text: string) => async (tx: ActorTransaction) =>
  (await tx.query<{ answer: string }>(write.sql, [key, text, ...write.values])).rows[0]!.answer;
const written = async ({ table, id }: Write) =>
  (
    await admin.query<{ id: string }>(
      `SELECT ${id} AS id FROM ${table} WHERE institution_id = $1`,
      [institutionId],
    )
  ).rows.map((row) => row.id);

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
    (answer) => ({ answer: answer as string | null, code: null as string | null }),
    (error: { code?: string }) => ({ answer: null, code: error.code ?? "no code" }),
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
  let answer: string | null = null;
  if (how === "commit") answer = await first.done;
  else await expect(first.done).rejects.toBe(ROLLED_BACK);
  return { first: answer, outcome: await repeating };
}

beforeAll(async () => {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET CONSTRAINTS ALL DEFERRED");
    await client.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      institutionId,
      `it-evidence-key-${suffix}`,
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
       VALUES ($1, $2, 'teacher', now()), ($1, $3, 'teacher', now())`,
      [institutionId, people.vesna.id, people.marko.id],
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
      `INSERT INTO institution.mentorship (id, institution_id, mentor_id, student_id, work_type)
       VALUES ($1, $2, $3, $4, 'master_thesis')`,
      [mentorshipId, institutionId, people.marko.id, people.ana.id],
    );
    await client.query(
      `INSERT INTO institution.faculty_work_rule
         (institution_id, work_type, ai_policy, ai_purposes, evidence_profile, import_allowed)
       VALUES ($1, 'master_thesis', 'partially_allowed', ARRAY[]::text[], 'extended', true)`,
      [institutionId],
    );
    await client.query(
      `INSERT INTO institution.faculty_rule_version
         (institution_id, work_type, version_no, ai_policy, ai_purposes, evidence_profile, import_allowed, origin)
       VALUES ($1, 'master_thesis', 1, 'partially_allowed', ARRAY[]::text[], 'extended', true, 'operator')
       ON CONFLICT DO NOTHING`,
      [institutionId],
    );
    for (const work of [
      { id: assignmentId, course: courseId, mentorship: null, by: people.vesna.id, type: "essay" },
      {
        id: mentoredAssignmentId,
        course: null,
        mentorship: mentorshipId,
        by: people.marko.id,
        type: "master_thesis",
      },
    ]) {
      const mentored = work.course === null;
      const document = mentored ? mentoredDocumentId : documentId;
      const project = `project-${document}`;
      await client.query(
        `INSERT INTO institution.assignment (id, course_id, mentorship_id, institution_id, current_version, created_by)
         VALUES ($1, $2, $3, $4, 1, $5)`,
        [work.id, work.course, work.mentorship, institutionId, work.by],
      );
      await client.query(
        `INSERT INTO institution.assignment_version
           (assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
            ai_purposes, evidence_profile, import_allowed, faculty_rule_version, created_by)
         VALUES ($1, 1, 'Izmisljeni zadatak', 'Sinteticki zadatak.', $2, now() - interval '1 day', now() + interval '1 day',
                 'partially_allowed', ARRAY[]::text[], 'extended', true, $3, $4)`,
        [work.id, work.type, mentored ? 1 : null, work.by],
      );
      await client.query(
        `INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id)
         VALUES ($1, 1, $2, $3)`,
        [work.id, people.ana.id, institutionId],
      );
      await client.query(
        "INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES ($1, $2, $3, $4)",
        [project, institutionId, work.id, people.ana.id],
      );
      await client.query(
        `INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision, current_content_hash)
         VALUES ($1, $2, $3, $4, 0, $5)`,
        [document, institutionId, project, people.ana.id, "a".repeat(64)],
      );
      await client.query(
        `INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
         VALUES ($1, $2, 0, NULL, $3, $4)`,
        [document, institutionId, people.ana.id, "a".repeat(64)],
      );
    }
    await client.query(
      `INSERT INTO institution.work_milestone (id, institution_id, assignment_id, position, title)
       VALUES ($1, $2, $3, 1, 'Izmisljena dionica')`,
      [milestoneId, institutionId, assignmentId],
    );
    await client.query(
      `INSERT INTO institution.addin_link
         (institution_id, assignment_id, student_id, code_hash, code_expires_at, token_hash, source, paired_at)
       VALUES ($1, $2, $3, $4, now() + interval '10 minutes', $5, 'addin_word', now())`,
      [institutionId, assignmentId, people.ana.id, randomBytes(32).toString("hex"), linkHash],
    );
    await client.query(
      `INSERT INTO institution.work_source (institution_id, assignment_id, student_id, id, record, added_by)
       VALUES ($1, $2, $3, $4, $5, $3)`,
      [
        institutionId,
        assignmentId,
        people.ana.id,
        sourceId,
        JSON.stringify({
          id: sourceId,
          type: "book",
          year: 2024,
          title: "Izmisljena knjiga",
          place: "Zagreb",
          publisher: "Izmisljeni nakladnik",
          authors: [{ kind: "person", family: "Izmisljena", given: "Ana" }],
        }),
      ],
    );
    await client.query(
      `INSERT INTO assistant.conversation (id, institution_id, student_id, assignment_id)
       VALUES ($1, $2, $3, $4)`,
      [conversationId, institutionId, people.ana.id, assignmentId],
    );
    await client.query(
      `INSERT INTO assistant.request
         (id, institution_id, student_id, assignment_id, assignment_version, conversation_id, idempotency_key,
          request_sha256, purpose_catalog_version, purpose_key, provider_id, model_id, config_version, state)
       VALUES ($1, $2, $3, $4, 1, $5, $6, $7, 1, 'proofreading', 'provider-test', 'model-test', 'test-1', 'reserved')`,
      [
        requestId,
        institutionId,
        people.ana.id,
        assignmentId,
        conversationId,
        randomUUID(),
        "b".repeat(64),
      ],
    );
    const say = (id: string, seq: number, role: string, content: string) =>
      client.query(
        `INSERT INTO assistant.message
           (id, conversation_id, institution_id, seq, request_id, role, content, content_sha256)
         VALUES ($1, $2, $3, $4, $5, $6, $7, encode(sha256(convert_to($7, 'UTF8')), 'hex'))`,
        [id, conversationId, institutionId, seq, requestId, role, content],
      );
    await say(randomUUID(), 1, "student_paragraph", "Izmisljeni odlomak.");
    await client.query(
      "UPDATE assistant.request SET state = 'sent', sent_at = now() WHERE id = $1",
      [requestId],
    );
    await client.query(
      "UPDATE assistant.request SET state = 'completed', finished_at = now() WHERE id = $1",
      [requestId],
    );
    await say(answerId, 2, "provider_response", "Izmisljeni tekst. Drugi tekst.");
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
    await client.query(
      "DELETE FROM institution.assignment_version WHERE assignment_id = ANY ($1)",
      [[assignmentId, mentoredAssignmentId]],
    );
    for (const table of [
      "institution.request_key",
      "institution.source_proof",
      "institution.work_source",
      "assistant.ai_transfer",
      "assistant.message",
      "assistant.request",
      "assistant.conversation",
      "evidence.submission_note",
      "evidence.origin_change",
      "evidence.input_rhythm",
      "institution.addin_record",
      "institution.addin_link",
      "collaboration.import_event",
      "collaboration.milestone_version",
      "institution.work_milestone",
      "institution.notice_acknowledgment",
      "audit.teacher_role_event",
      "audit.access_log",
      "evidence.document_revision",
      "evidence.document",
      "evidence.project",
      "institution.assignment",
      "institution.mentorship",
      "institution.faculty_rule_version",
      "institution.faculty_work_rule",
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

describe.each(WRITES)("$call over two real connections", (write) => {
  it("writes once when the same request is sent twice at once", async () => {
    const before = await written(write);
    const { first, outcome } = await race(write, "Izmisljeni tekst.", "commit");
    expect(outcome).toEqual({ answer: first, code: null });
    expect(await written(write)).toHaveLength(before.length + 1);
  });

  it("refuses another text under the key once the first one is written", async () => {
    const before = await written(write);
    const { outcome } = await race(write, "Drugi tekst.", "commit");
    expect(outcome).toEqual({ answer: null, code: "ZD409" });
    expect(await written(write)).toHaveLength(before.length + 1);
  });

  it("writes the second request when the first one is rolled back", async () => {
    const before = await written(write);
    const { outcome } = await race(write, "Drugi tekst.", "rollback");
    expect(outcome.code).toBeNull();
    expect(await written(write)).toHaveLength(before.length + 1);
  });
});

describe("access that ends while the repeat waits", () => {
  it("refuses a former mentor", async () => {
    const write = WRITES.find(({ from }) => from === "marko")!;
    const { first, outcome } = await race(write, "Izmisljeni tekst.", "commit", async () => {
      await admin.query("UPDATE institution.mentorship SET ended_at = now() WHERE id = $1", [
        mentorshipId,
      ]);
    });
    expect(first).not.toBeNull();
    expect(outcome).toEqual({ answer: null, code: "ZD404" });
  });
});
