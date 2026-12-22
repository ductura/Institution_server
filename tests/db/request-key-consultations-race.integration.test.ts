import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor, type ActorTransaction } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// ARH-S9b: a consultation slot, record, addition or task sent twice at once is written once. pgTAP
// (db/main/tests/460) runs in one transaction and cannot race two calls, so here two real
// connections do: the second request with the key arrives while the first is still open and waits.
// Every person, course and text is invented; random ids of one random institution, removed
// afterwards. Loopback only.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The consultation key race test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const applicationName = `it_consultation_key_${suffix}`;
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
const recordId = randomUUID();
const documentId = `doc-ana-${suffix}`;
const person = () => ({ id: randomUUID(), token: randomBytes(32).toString("base64url") });
const people = { vesna: person(), ana: person() };
type Name = keyof typeof people;

type Write = { from: Name; call: string; sql: string; values: unknown[]; table: string };
/** Every action answers the id of what it wrote; $1 is the key and $2 the text. */
const WRITES: Write[] = [
  {
    from: "ana",
    call: "request_consultation_slot_with_key",
    sql: "SELECT institution.request_consultation_slot_with_key($3, $1, $4, $2, NULL, NULL, NULL) AS id",
    values: [documentId, new Date(Date.now() + 48 * 3_600_000).toISOString()],
    table: "institution.consultation_slot",
  },
  {
    from: "vesna",
    call: "create_consultation_record_with_key",
    sql: "SELECT collaboration.create_consultation_record_with_key($3, $1, '2026-11-18', 1, $2, 'Izmisljeni dogovor.', NULL) AS id",
    values: [documentId],
    table: "collaboration.consultation_record",
  },
  {
    from: "vesna",
    call: "add_consultation_addition_with_key",
    sql: "SELECT addition_id AS id FROM collaboration.add_consultation_addition_with_key($3, $1, $4, $2)",
    values: [documentId, recordId],
    table: "collaboration.consultation_addition",
  },
  {
    from: "vesna",
    call: "add_consultation_task_with_key",
    sql: "SELECT collaboration.add_consultation_task_with_key($3, $1, $4, $2, NULL, NULL) AS id",
    values: [documentId, recordId],
    table: "collaboration.consultation_task",
  },
];

const send = (write: Write, key: string, text: string) => async (tx: ActorTransaction) =>
  (await tx.query<{ id: string }>(write.sql, [key, text, ...write.values])).rows[0]!.id;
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
      `it-consultation-key-${suffix}`,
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
    await client.query(
      `INSERT INTO collaboration.consultation_record
         (id, institution_id, document_id, assignment_id, owner_id, held_on, revision, topic, agreement, created_by)
       VALUES ($1, $2, $3, $4, $5, '2026-11-18', 1, 'Izmisljena tema', 'Izmisljeni dogovor.', $6)`,
      [recordId, institutionId, documentId, assignmentId, people.ana.id, people.vesna.id],
    );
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
    await client.query("DELETE FROM institution.assignment_version WHERE assignment_id = $1", [
      assignmentId,
    ]);
    for (const table of [
      "institution.request_key",
      "institution.notification",
      "collaboration.consultation_task",
      "collaboration.consultation_addition",
      "collaboration.consultation_record",
      "institution.consultation_slot",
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

describe.each(WRITES)("$call over two real connections", (write) => {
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

  it.each(WRITES)("$call refuses $from who left the course", async (write) => {
    try {
      const { first, outcome } = await race(write, "Izmisljeni tekst.", "commit", async () => {
        expect((await setMemberTo(write, true)).rowCount).toBe(1);
      });
      expect(first).not.toBeNull();
      expect(outcome).toEqual({ id: null, code: "ZD403" });
    } finally {
      await setMemberTo(write, false);
    }
  });
});
