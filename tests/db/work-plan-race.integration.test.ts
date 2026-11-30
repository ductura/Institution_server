import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { type ActorTransaction, createWithActor } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// SRV-PLAN-VERZIJA (DAN-622, 20261221240000): pgTAP runs in one transaction and
// cannot race two writes of a plan. Here two real sessions write the plan of one
// work at the same version: the first keeps its transaction open (the controlled
// point of waiting), the second waits on the version row in PostgreSQL, and once
// the first commits the second is ZD409 and writes nothing. The same for a first
// write from version 0, for a late write behind an emptying, and for the
// retention delete, which takes the version row first as every write does.
// Every person, course and text is invented; random ids of one random
// institution, removed afterwards. Loopback only.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The work plan race test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const applicationName = `it_work_plan_${suffix}`;
const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 2 });
const app = new pg.Pool({
  connectionString: process.env.APP_DATABASE_URL,
  max: 6,
  application_name: applicationName,
});
const withActor = createWithActor(app);

const institutionId = randomUUID();
const courseId = randomUUID();
const assignmentId = randomUUID();
const names = ["vesna", "ana"] as const;
type Name = (typeof names)[number];
const people = Object.fromEntries(
  names.map((name) => [name, { id: randomUUID(), token: randomBytes(32).toString("base64url") }]),
) as Record<Name, { id: string; token: string }>;
const document = `doc-ana-plan-${suffix}`;
const NODE = "1f0e2d3c-4b5a-4968-8776-655443322110";

/** The conditional write of Ana's plan with `question` at `expected`; the new version. */
const write = (question: string | null, expected: string) => async (tx: ActorTransaction) =>
  (
    await tx.query<{ version: string }>(
      `SELECT state_version::text AS version FROM collaboration.put_work_plan_v($1, $2, $3::jsonb, '[]'::jsonb, $4::bigint)`,
      [
        document,
        question,
        JSON.stringify(question === null ? [] : [{ nodeId: NODE, purpose: "Izmisljena svrha." }]),
        expected,
      ],
    )
  ).rows[0]!.version;

/** Waits until a call matching `pattern` is in PostgreSQL and blocked by another transaction. */
async function waitForBlocked(pattern: string, name = applicationName, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await admin.query<{ blocked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_stat_activity a
          WHERE a.application_name = $1 AND a.state = 'active' AND a.query ILIKE $2
            AND a.wait_event_type = 'Lock' AND cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0
       ) AS blocked`,
      [name, `%${pattern}%`],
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

/** The plan as stored: question|stateVersion|lastClearedVersion, or "none". */
const stored = async () =>
  (
    await admin.query<{ v: string }>(
      `SELECT coalesce(p.question, '-') || '|' || v.state_version || '|' || v.last_cleared_version AS v
         FROM collaboration.work_plan_version v
         LEFT JOIN collaboration.work_plan p USING (document_id, institution_id)
        WHERE v.document_id = $1`,
      [document],
    )
  ).rows[0]?.v ?? "none";

/** A second session whose application name the wait check can tell apart. */
const retention = new pg.Pool({
  connectionString: SAFE_ADMIN_URL,
  max: 1,
  application_name: `${applicationName}_retention`,
});

beforeAll(async () => {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET CONSTRAINTS ALL DEFERRED");
    await client.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      institutionId,
      `it-work-plan-${suffix}`,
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
    await client.query(
      "INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at) VALUES ($1, $2, 'teacher', now())",
      [institutionId, people.vesna.id],
    );
    await client.query(
      `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
       VALUES ($1, $2, $3, '2026/2027', 'partially_allowed', $4)`,
      [courseId, institutionId, `Izmisljeni kolegij ${suffix}`, people.vesna.id],
    );
    for (const name of names)
      await client.query(
        "INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES ($1, $2, $3, $4)",
        [courseId, institutionId, people[name].id, name === "vesna" ? "teacher" : "student"],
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
      "INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id) VALUES ($1, 1, $2, $3)",
      [assignmentId, people.ana.id, institutionId],
    );
    await client.query(
      "INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES ($1, $2, $3, $4)",
      [`project-${document}`, institutionId, assignmentId, people.ana.id],
    );
    await client.query(
      `INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_revision, current_content_hash)
       VALUES ($1, $2, $3, $4, 0, $5)`,
      [document, institutionId, `project-${document}`, people.ana.id, "a".repeat(64)],
    );
    await client.query(
      `INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
       VALUES ($1, $2, 0, NULL, $3, $4)`,
      [document, institutionId, people.ana.id, "a".repeat(64)],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
});

/** Each case starts from a work never written. */
beforeEach(async () => {
  await admin.query("SELECT collaboration.delete_work_plans($1, $2)", [document, institutionId]);
});

afterAll(async () => {
  try {
    await app.end();
    await retention.end();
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
      "collaboration.work_plan",
      "collaboration.work_plan_version",
      "audit.access_log",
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

describe("two sessions write the plan of one work, over real connections", () => {
  it("two first writes from version 0: the second waits, then is a conflict and writes nothing", async () => {
    const first = hold(people.ana.token, write("Prvi uredaj?", "0"));
    let second: ReturnType<typeof settle<string>>;
    try {
      expect(await first.answered).toBe("1");
      second = settle(withActor(people.ana.token, write("Drugi uredaj?", "0")));
      await waitForBlocked("put_work_plan_v");
    } finally {
      first.release();
    }
    expect(await first.done).toBe("1");
    expect(await second).toEqual({ value: null, code: "ZD409" });
    expect(await stored()).toBe("Prvi uredaj?|1|0");
  });

  it("two writes at a version that exists: the second waits, then is a conflict", async () => {
    await withActor(people.ana.token, write("Pocetak?", "0"));
    await withActor(people.ana.token, write("Nastavak?", "1"));
    const first = hold(people.ana.token, write("Prvi uredaj?", "2"));
    let second: ReturnType<typeof settle<string>>;
    try {
      expect(await first.answered).toBe("3");
      second = settle(withActor(people.ana.token, write("Drugi uredaj?", "2")));
      await waitForBlocked("put_work_plan_v");
    } finally {
      first.release();
    }
    expect(await first.done).toBe("3");
    expect(await second).toEqual({ value: null, code: "ZD409" });
    expect(await stored()).toBe("Prvi uredaj?|3|0");
  });

  it("a late write behind an emptying, and behind an emptying and a new plan, is a conflict", async () => {
    await withActor(people.ana.token, write("Pocetak?", "0"));
    const emptying = hold(people.ana.token, write(null, "1"));
    let late: ReturnType<typeof settle<string>>;
    try {
      expect(await emptying.answered).toBe("2");
      late = settle(withActor(people.ana.token, write("Zakasnjelo?", "1")));
      await waitForBlocked("put_work_plan_v");
    } finally {
      emptying.release();
    }
    await emptying.done;
    expect(await late).toEqual({ value: null, code: "ZD409" });
    expect(await stored()).toBe("-|2|2");
    expect(await withActor(people.ana.token, write("Novi plan?", "2"))).toBe("3");
    expect(await settle(withActor(people.ana.token, write("Zakasnjelo?", "1")))).toEqual({
      value: null,
      code: "ZD409",
    });
    expect(await settle(withActor(people.ana.token, write("Zakasnjelo?", "0")))).toEqual({
      value: null,
      code: "ZD409",
    });
    expect(await stored()).toBe("Novi plan?|3|2");
  });

  it("the retention delete waits for an open write on the version row, then removes both rows", async () => {
    await withActor(people.ana.token, write("Pocetak?", "0"));
    const writing = hold(people.ana.token, write("Upis?", "1"));
    let deleting: ReturnType<typeof settle<unknown>>;
    try {
      expect(await writing.answered).toBe("2");
      deleting = settle(
        retention.query("SELECT collaboration.delete_work_plans($1, $2)", [
          document,
          institutionId,
        ]),
      );
      await waitForBlocked("delete_work_plans", `${applicationName}_retention`);
    } finally {
      writing.release();
    }
    expect(await writing.done).toBe("2");
    expect((await deleting).code).toBeNull();
    expect(await stored()).toBe("none");
    expect(
      (
        await admin.query("SELECT 1 FROM collaboration.work_plan WHERE document_id = $1", [
          document,
        ])
      ).rowCount,
    ).toBe(0);
  });
});
