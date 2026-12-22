import { createHash, randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor, type ActorTransaction } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// ARH-S9b: an assessment published twice at once is one publication, and an old request never takes
// the place of a newer assessment. pgTAP (db/main/tests/493) runs in one transaction and cannot race
// two calls, so here two real connections do: the second request arrives while the first is still
// open and waits. Every person, course and text is invented; random ids of one random institution,
// removed afterwards. Loopback only.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The assessment publication key race test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const applicationName = `it_assessment_key_${suffix}`;
const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 2 });
const app = new pg.Pool({
  connectionString: process.env.APP_DATABASE_URL,
  max: 4,
  application_name: applicationName,
});
const withActor = createWithActor(app);

const institutionId = randomUUID();
const courseId = randomUUID();
const person = () => ({ id: randomUUID(), token: randomBytes(32).toString("base64url") });
const people = { vesna: person(), ana: person() };
/** A submitted work with an assignment of its own for each test. */
const works = ["same", "other", "undone", "stale", "newer", "ended"].map(
  (name) => `doc-${name}-${suffix}`,
);
const assignmentIds = works.map(() => randomUUID());
const TEXT = `{"nodes":[{"children":[{"text":"Izmisljeni tekst ${suffix}.","type":"text"}],"id":"00000000-0000-4000-8000-000000000001","type":"paragraph"}],"schemaVersion":1}`;
const HASH = createHash("sha256").update(TEXT, "utf8").digest("hex");
/** The student hands the work in; answers the id the teacher is shown. */
const submissionIds: string[] = [];
const submit = (documentId: string) => async (tx: ActorTransaction) => {
  const { rows } = await tx.query<{ requestId: string }>(
    'SELECT submission_request_id AS "requestId" FROM app.request_submission($1, 1)',
    [documentId],
  );
  const { rows: recorded } = await tx.query<{ outcome: string; id: string }>(
    "SELECT outcome, submission_id AS id FROM app.record_submission($1, $2)",
    [rows[0]!.requestId, HASH],
  );
  expect(recorded[0]!.outcome).toBe("recorded");
  return recorded[0]!.id;
};

type Answer = { id: string; created: boolean };
const CALL = "publish_assessment_with_key";
/** `latest` is the publication the teacher was shown: null is none, undefined is not compared. */
const publish =
  (index: number, key: string, feedback: string, latest?: string | null) =>
  async (tx: ActorTransaction) =>
    (
      await tx.query<Answer>(
        `SELECT id, created FROM collaboration.${CALL}($1, $2, true, $3, $4, $5, 0, '[]', $6)`,
        [works[index], key, submissionIds[index], latest !== undefined, latest ?? null, feedback],
      )
    ).rows[0]!;
const publications = async (index: number) =>
  (
    await admin.query<{ feedback: string }>(
      "SELECT feedback FROM collaboration.assessment_publication WHERE document_id = $1 ORDER BY published_at",
      [works[index]],
    )
  ).rows.map(({ feedback }) => feedback);

/** Waits until a call of `name` is in PostgreSQL and blocked by another transaction. */
async function waitForBlocked(timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await admin.query<{ blocked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_stat_activity a
          WHERE a.application_name = $1 AND a.state = 'active' AND a.query ILIKE $2
            AND a.wait_event_type = 'Lock' AND cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0
       ) AS blocked`,
      [applicationName, `%${CALL}%`],
    );
    if (result.rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`The call ${CALL} did not reach PostgreSQL and wait on another transaction.`);
}

const settle = (promise: Promise<Answer>) =>
  promise.then(
    (answer) => ({ answer, code: null as string | null }),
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

/** The second request arrives and waits while the first is open. */
async function race(
  first: (tx: ActorTransaction) => Promise<Answer>,
  second: (tx: ActorTransaction) => Promise<Answer>,
  how: "commit" | "rollback" = "commit",
) {
  const { token } = people.vesna;
  const held = hold(token, first);
  let answer: Answer;
  let repeating: ReturnType<typeof settle>;
  try {
    answer = await held.answered;
    repeating = settle(withActor(token, second));
    await waitForBlocked();
  } finally {
    held.end(how);
  }
  if (how === "commit") await held.done;
  else await expect(held.done).rejects.toBe(ROLLED_BACK);
  return { first: answer, second: await repeating };
}

beforeAll(async () => {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET CONSTRAINTS ALL DEFERRED");
    await client.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      institutionId,
      `it-assessment-key-${suffix}`,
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
    for (const [index, documentId] of works.entries()) {
      const assignmentId = assignmentIds[index]!;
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
      const projectId = `project-${index}-${suffix}`;
      await client.query(
        "INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES ($1, $2, $3, $4)",
        [projectId, institutionId, assignmentId, people.ana.id],
      );
      await client.query(
        `INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision, current_content_hash)
         VALUES ($1, $2, $3, $4, 1, $5)`,
        [documentId, institutionId, projectId, people.ana.id, HASH],
      );
      await client.query(
        `INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
         VALUES ($1, $2, 0, NULL, $3, $4), ($1, $2, 1, 0, $3, $4)`,
        [documentId, institutionId, people.ana.id, HASH],
      );
      await client.query(
        "INSERT INTO evidence.document_checkpoint (document_id, institution_id, revision, body) VALUES ($1, $2, 1, $3)",
        [documentId, institutionId, TEXT],
      );
      await client.query(
        "INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id) VALUES ($1, 1, $2, $3)",
        [assignmentId, people.ana.id, institutionId],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  for (const documentId of works)
    submissionIds.push(await withActor(people.ana.token, submit(documentId)));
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
    await client.query("DELETE FROM institution.assignment_version WHERE assignment_id = ANY($1)", [
      assignmentIds,
    ]);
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

describe("an assessment published over two real connections", () => {
  it("is published once when the same request is sent twice at once", async () => {
    const key = randomUUID();
    const send = publish(0, key, "Izmisljena ocjena.");
    const { first, second } = await race(send, send);
    expect(first.created).toBe(true);
    expect(second).toEqual({ answer: { id: first.id, created: false }, code: null });
    expect(await publications(0)).toEqual(["Izmisljena ocjena."]);
  });

  it("refuses another feedback under the key once the first request is kept", async () => {
    const key = randomUUID();
    const { second } = await race(publish(1, key, "Prva ocjena."), publish(1, key, "Druga."));
    expect(second).toEqual({ answer: null, code: "ZD409" });
    expect(await publications(1)).toEqual(["Prva ocjena."]);
  });

  it("publishes with the second request when the first one is rolled back", async () => {
    const send = publish(2, randomUUID(), "Izmisljena ocjena.");
    const { second } = await race(send, send, "rollback");
    expect(second).toMatchObject({ answer: { created: true }, code: null });
    expect(await publications(2)).toEqual(["Izmisljena ocjena."]);
  });

  it("refuses a teacher who was shown no publication when another one came first", async () => {
    const { second } = await race(
      publish(3, randomUUID(), "Prva ocjena.", null),
      publish(3, randomUUID(), "Druga ocjena.", null),
    );
    expect(second).toEqual({ answer: null, code: "ZD409" });
    expect(await publications(3)).toEqual(["Prva ocjena."]);
  });

  it("does not bring an old assessment back when its request comes again behind a newer one", async () => {
    const old = publish(4, randomUUID(), "Stara ocjena.");
    const { id } = await withActor(people.vesna.token, old);
    const { second } = await race(publish(4, randomUUID(), "Nova ocjena.", id), old);
    expect(second).toEqual({ answer: { id, created: false }, code: null });
    expect(await publications(4)).toEqual(["Stara ocjena.", "Nova ocjena."]);
  });

  // The last one: Vesna no longer teaches the course afterwards. The first call holds her relation,
  // so it ends between the two requests and not while the second one waits.
  it("answers a teacher who left the course before the repeat as a stranger", async () => {
    const send = publish(5, randomUUID(), "Izmisljena ocjena.");
    await withActor(people.vesna.token, send);
    await admin.query("DELETE FROM institution.course_member WHERE user_id = $1", [
      people.vesna.id,
    ]);
    expect(await settle(withActor(people.vesna.token, send))).toEqual({
      answer: null,
      code: "ZD403",
    });
  });
});
