import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor, type ActorTransaction } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// ARH-S9b: a name of a saved point sent twice at once is kept once. pgTAP (db/main/tests/491) runs in
// one transaction and cannot race two calls, so here two real connections do: the second request
// with the key arrives while the first is still open and waits. Every person, course and text is
// invented; random ids of one random institution, removed afterwards. Loopback only.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The saved point key race test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const applicationName = `it_point_key_${suffix}`;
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
/** A work and an assignment of its own for each test: a point is one per revision. */
const works = ["same", "other", "undone", "ended"].map((name) => `doc-${name}-${suffix}`);
const assignmentIds = works.map(() => randomUUID());
const HASH = "a".repeat(64);

type Answer = { outcome: string; revision: string | null };
const CALL = "record_revision_point_with_key";
const save = (documentId: string, key: string, name: string) => async (tx: ActorTransaction) =>
  (
    await tx.query<Answer>(
      `SELECT outcome, revision::text AS revision FROM app.${CALL}($1, $2, $3)`,
      [documentId, key, name],
    )
  ).rows[0]!;
const namesOf = async (documentId: string) =>
  (
    await admin.query<{ name: string }>(
      "SELECT name FROM evidence.revision_point WHERE document_id = $1 ORDER BY revision",
      [documentId],
    )
  ).rows.map(({ name }) => name);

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

/** The second request arrives while the first is open; `meanwhile` runs while it waits. */
async function race(
  documentId: string,
  second: string,
  how: "commit" | "rollback",
  meanwhile = async () => {},
) {
  const { token } = people.ana;
  const key = randomUUID();
  const first = hold(token, save(documentId, key, "Izmisljena tocka"));
  let repeating: ReturnType<typeof settle>;
  try {
    await first.answered;
    repeating = settle(withActor(token, save(documentId, key, second)));
    await waitForBlocked();
    await meanwhile();
  } finally {
    first.end(how);
  }
  if (how === "commit") await first.done;
  else await expect(first.done).rejects.toBe(ROLLED_BACK);
  return repeating;
}

beforeAll(async () => {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET CONSTRAINTS ALL DEFERRED");
    await client.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      institutionId,
      `it-point-key-${suffix}`,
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
    await client.query("DELETE FROM institution.assignment_version WHERE assignment_id = ANY($1)", [
      assignmentIds,
    ]);
    for (const table of [
      "institution.request_key",
      "institution.notification",
      "evidence.revision_point",
      "audit.teacher_role_event",
      "audit.access_log",
      "evidence.document_revision",
      "evidence.document",
      "evidence.project",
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

describe("a saved point over two real connections", () => {
  it("is kept once when the same request is sent twice at once", async () => {
    const outcome = await race(works[0]!, "Izmisljena tocka", "commit");
    expect(outcome).toEqual({ answer: { outcome: "saved", revision: "1" }, code: null });
    expect(await namesOf(works[0]!)).toEqual(["Izmisljena tocka"]);
  });

  it("refuses another name under the key once the first one is kept", async () => {
    const outcome = await race(works[1]!, "Druga tocka", "commit");
    expect(outcome).toEqual({ answer: null, code: "ZD409" });
    expect(await namesOf(works[1]!)).toEqual(["Izmisljena tocka"]);
  });

  it("keeps the second request when the first one is rolled back", async () => {
    const outcome = await race(works[2]!, "Druga tocka", "rollback");
    expect(outcome).toEqual({ answer: { outcome: "saved", revision: "1" }, code: null });
    expect(await namesOf(works[2]!)).toEqual(["Druga tocka"]);
  });

  // The last one: Ana is no longer in the course afterwards.
  it("answers a student who left the course meanwhile as a stranger", async () => {
    const outcome = await race(works[3]!, "Izmisljena tocka", "commit", async () => {
      await admin.query("DELETE FROM institution.course_member WHERE user_id = $1", [
        people.ana.id,
      ]);
    });
    expect(outcome).toEqual({ answer: { outcome: "not_found", revision: null }, code: null });
  });
});
