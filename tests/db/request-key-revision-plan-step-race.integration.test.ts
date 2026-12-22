import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor, type ActorTransaction } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// ARH-S9b: a response to a plan item sent twice at once is one step. pgTAP (db/main/tests/492) runs in
// one transaction and cannot race two calls, so here two real connections do: the second request
// with the key arrives while the first is still open and waits. Every person, course and text is
// invented; random ids of one random institution, removed afterwards. Loopback only.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The revision plan step key race test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const applicationName = `it_plan_step_key_${suffix}`;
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
/** A work, a plan and one item of its own for each test: a response starts the item's chain. */
const works = ["same", "other", "undone", "ended"].map((name) => `doc-${name}-${suffix}`);
const assignmentIds = works.map(() => randomUUID());
const planIds = works.map(() => randomUUID());
const itemIds = works.map(() => randomUUID());
const HASH = "a".repeat(64);

type Answer = { seq: number };
const CALL = "add_revision_plan_step_with_key";
const respond = (index: number, key: string, note: string) => async (tx: ActorTransaction) =>
  (
    await tx.query<Answer>(
      `SELECT step_seq AS seq FROM collaboration.${CALL}($1, $2, $3, $4, 'response', 'kept', $5)`,
      [works[index]!, key, planIds[index]!, itemIds[index]!, note],
    )
  ).rows[0]!;
const notesOf = async (index: number) =>
  (
    await admin.query<{ body: string }>(
      "SELECT body FROM collaboration.revision_plan_step WHERE item_id = $1 ORDER BY seq",
      [itemIds[index]],
    )
  ).rows.map(({ body }) => body);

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
  index: number,
  second: string,
  how: "commit" | "rollback",
  meanwhile = async () => {},
) {
  const { token } = people.ana;
  const key = randomUUID();
  const first = hold(token, respond(index, key, "Izmisljena napomena."));
  let repeating: ReturnType<typeof settle>;
  try {
    await first.answered;
    repeating = settle(withActor(token, respond(index, key, second)));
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
      `it-plan-step-key-${suffix}`,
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
        `INSERT INTO collaboration.revision_plan
         (id, institution_id, document_id, assignment_id, owner_id, revision, author_id)
         VALUES ($1, $2, $3, $4, $5, 1, $6)`,
        [planIds[index], institutionId, documentId, assignmentId, people.ana.id, people.vesna.id],
      );
      await client.query(
        `INSERT INTO collaboration.revision_plan_item (id, plan_id, institution_id, position, body)
         VALUES ($1, $2, $3, 1, 'Izmisljena stavka.')`,
        [itemIds[index], planIds[index], institutionId],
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
      "collaboration.revision_plan_step",
      "collaboration.revision_plan_item",
      "collaboration.revision_plan",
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

describe("a revision plan step over two real connections", () => {
  it("is written once when the same request is sent twice at once", async () => {
    const outcome = await race(0, "Izmisljena napomena.", "commit");
    expect(outcome).toEqual({ answer: { seq: 1 }, code: null });
    expect(await notesOf(0)).toEqual(["Izmisljena napomena."]);
  });

  it("refuses another note under the key once the first one is kept", async () => {
    const outcome = await race(1, "Druga napomena.", "commit");
    expect(outcome).toEqual({ answer: null, code: "ZD409" });
    expect(await notesOf(1)).toEqual(["Izmisljena napomena."]);
  });

  it("keeps the second request when the first one is rolled back", async () => {
    const outcome = await race(2, "Druga napomena.", "rollback");
    expect(outcome).toEqual({ answer: { seq: 1 }, code: null });
    expect(await notesOf(2)).toEqual(["Druga napomena."]);
  });

  // The last one: Ana is no longer in the course afterwards.
  it("answers a student who left the course meanwhile as a stranger", async () => {
    const outcome = await race(3, "Izmisljena napomena.", "commit", async () => {
      await admin.query("DELETE FROM institution.course_member WHERE user_id = $1", [
        people.ana.id,
      ]);
    });
    expect(outcome).toEqual({ answer: null, code: "ZD403" });
  });
});
