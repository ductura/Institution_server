import { createHash, randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type ActorTransaction, createWithActor } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// ARH-D2: pgTAP runs in one transaction and cannot race two calls. Here two
// real connections do, over 20261226470000. A decision about a deletion request
// races the link of the same document to a team, and the trash races the
// submission of the same draft. Both sides lock the document, so whichever comes
// second waits and then answers from what the first one committed. Every person,
// course and text is invented; random ids of one random institution, removed
// afterwards. Loopback only.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The work deletion race test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const applicationName = `it_work_deletion_${suffix}`;
const admin = new pg.Pool({
  connectionString: SAFE_ADMIN_URL,
  max: 3,
  application_name: applicationName,
});
const app = new pg.Pool({
  connectionString: process.env.APP_DATABASE_URL,
  max: 4,
  application_name: applicationName,
});
const withActor = createWithActor(app);

const institutionId = randomUUID();
const courseId = randomUUID();
const assignmentId = randomUUID();
/** One student, and so one document and at most one submission, for every case. */
const students = [
  "linkApprove",
  "linkReject",
  "approveLink",
  "submitTrash",
  "trashSubmit",
] as const;
const names = ["vesna", ...students] as const;
type Name = (typeof names)[number];
type Student = (typeof students)[number];
const people = Object.fromEntries(
  names.map((name) => [name, { id: randomUUID(), token: randomBytes(32).toString("base64url") }]),
) as Record<Name, { id: string; token: string }>;
const requests = Object.fromEntries(students.map((name) => [name, randomUUID()])) as Record<
  Student,
  string
>;
const documentOf = (name: Student) => `doc-${name}-${suffix}`;
const HASH = createHash("sha256").update(suffix, "utf8").digest("hex");

/** Waits until a call matching `pattern` is in PostgreSQL and blocked by another transaction. */
async function waitForBlocked(pattern: string, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await admin.query<{ blocked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_stat_activity a
          WHERE a.application_name = $1 AND a.state = 'active' AND a.query LIKE $2
            AND a.pid <> pg_catalog.pg_backend_pid()
            AND a.wait_event_type = 'Lock' AND cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0
       ) AS blocked`,
      [applicationName, `%${pattern}%`],
    );
    if (result.rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`The call ${pattern} did not reach PostgreSQL and wait on another transaction.`);
}

/** Runs a call in its own transaction and commits it once `until` has settled. */
type Side = <T>(call: (tx: ActorTransaction) => Promise<T>, until: Promise<unknown>) => Promise<T>;
const as =
  (name: Name): Side =>
  (call, until) =>
    withActor(people[name].token, async (tx) => {
      const value = await call(tx);
      await until;
      return value;
    });
/** The link of a document to a team, as app.open_student_work writes it. */
async function link(name: Student, until: Promise<unknown>, linked: () => void = () => {}) {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO evidence.team_document (document_id, institution_id, assignment_id, team_id, holder_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [documentOf(name), institutionId, assignmentId, randomUUID(), people[name].id],
    );
    linked();
    await until;
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/** A promise and the function that settles it. */
function signal() {
  let fire!: () => void;
  const fired = new Promise<void>((resolve) => {
    fire = resolve;
  });
  return { fired, fire };
}

/**
 * Starts `first` and, once it has its answer, `second`. `first` commits only
 * after `second` is seen waiting on it (`pattern`), so the order is certain.
 */
async function inOrder<A, B>(
  first: (answered: () => void, until: Promise<unknown>) => Promise<A>,
  second: () => Promise<B>,
  pattern: string,
): Promise<[A, B]> {
  const answered = signal();
  const release = signal();
  const holder = first(answered.fire, release.fired);
  await Promise.race([answered.fired, holder]);
  const waiter = second();
  try {
    await waitForBlocked(pattern);
  } finally {
    release.fire();
    await Promise.allSettled([holder, waiter]);
  }
  return [await holder, await waiter];
}

const outcomeOf =
  (sql: string, values: unknown[], answered: () => void = () => {}) =>
  async (tx: ActorTransaction) => {
    const { rows } = await tx.query<{ outcome: string }>(sql, values);
    answered();
    return rows[0]?.outcome;
  };
const now = Promise.resolve();
const decide = (name: Student, verb: "approve" | "reject", answered?: () => void) =>
  outcomeOf(`SELECT outcome FROM app.${verb}_work_deletion($1)`, [requests[name]], answered);
const trash = (name: Student, answered?: () => void) =>
  outcomeOf("SELECT outcome FROM app.trash_draft($1)", [documentOf(name)], answered);
const submit = (name: Student, answered?: () => void) =>
  outcomeOf("SELECT outcome FROM app.request_submission($1, 1)", [documentOf(name)], answered);

/** What is stored about a document: its request, its links, submissions, live trash and trail. */
const stored = async (name: Student) =>
  (
    await admin.query(
      `SELECT (SELECT state FROM evidence.work_deletion_request WHERE document_id = $1) AS request,
              (SELECT count(*)::int FROM evidence.team_document WHERE document_id = $1) AS links,
              (SELECT count(*)::int FROM evidence.submission_request WHERE document_id = $1) AS submissions,
              (SELECT count(*)::int FROM evidence.draft_trash
                WHERE document_id = $1 AND restored_at IS NULL) AS live_trash,
              ARRAY(SELECT kind FROM evidence.work_deletion_event
                     WHERE document_id = $1 ORDER BY kind) AS trail`,
      [documentOf(name)],
    )
  ).rows[0];

async function inTransaction(work: (client: pg.PoolClient) => Promise<void>) {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await work(client);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

beforeAll(() =>
  inTransaction(async (client) => {
    await client.query("SET CONSTRAINTS ALL DEFERRED");
    await client.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      institutionId,
      `it-work-deletion-${suffix}`,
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
    await client.query("SELECT institution.appoint_institution_admin($1, 'Zahtjev T/2026')", [
      people.vesna.id,
    ]);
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
    for (const name of students) {
      const document = documentOf(name);
      const { id } = people[name];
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
    }
    for (const name of ["linkApprove", "linkReject", "approveLink"] as const)
      await client.query(
        `INSERT INTO evidence.work_deletion_request (id, institution_id, document_id, requester_id, reason)
         VALUES ($1, $2, $3, $4, 'Izmisljeni razlog.')`,
        [requests[name], institutionId, documentOf(name), people[name].id],
      );
  }),
);

afterAll(async () => {
  try {
    await app.end();
    await inTransaction(async (client) => {
      // Disposable synthetic rows only; the append-only triggers stay active in normal operation.
      await client.query("SET LOCAL session_replication_role = replica");
      for (const table of [
        "audit.access_log",
        "audit.teacher_role_event",
        "evidence.work_deletion_event",
        "evidence.work_deletion_request",
        "evidence.draft_trash",
        "evidence.submission_request",
        "evidence.team_document",
        "evidence.document_revision",
        "evidence.document",
        "evidence.project",
        "institution.notice_acknowledgment",
      ])
        await client.query(`DELETE FROM ${table} WHERE institution_id = $1`, [institutionId]);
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
      ])
        await client.query(`DELETE FROM ${table} WHERE institution_id = $1`, [institutionId]);
      await client.query("DELETE FROM identity.institution WHERE id = $1", [institutionId]);
    });
  } finally {
    await admin.end();
  }
});

describe("a decision about a deletion request and the link of its document to a team", () => {
  it.each([
    ["approve", "linkApprove"],
    ["reject", "linkReject"],
  ] as const)(
    "a link not committed yet is waited for; the call to %s then reads the request as not found",
    async (verb, name) => {
      const [, outcome] = await inOrder(
        (answered, until) => link(name, until, answered),
        () => as("vesna")(decide(name, verb), now),
        `${verb}_work_deletion`,
      );
      expect(outcome).toBe("not_found");
      expect(await stored(name)).toMatchObject({ request: "pending", links: 1, trail: [] });
    },
  );

  it("an approval not committed yet holds the link back until it is recorded", async () => {
    const [outcome] = await inOrder(
      (answered, until) => as("vesna")(decide("approveLink", "approve", answered), until),
      () => link("approveLink", now),
      "INSERT INTO evidence.team_document",
    );
    expect(outcome).toBe("approved");
    expect(await stored("approveLink")).toMatchObject({
      request: "approved",
      links: 1,
      trail: ["deletion_approved"],
    });
  });
});

describe("the submission of a draft and its trash", () => {
  it("a submission not committed yet is waited for; the draft is then not trashed", async () => {
    const [submission, outcome] = await inOrder(
      (answered, until) => as("submitTrash")(submit("submitTrash", answered), until),
      () => as("submitTrash")(trash("submitTrash"), now),
      "app.trash_draft",
    );
    expect([submission, outcome]).toEqual(["requested", "submitted"]);
    expect(await stored("submitTrash")).toMatchObject({
      submissions: 1,
      live_trash: 0,
      trail: [],
    });
  });

  it("a trash not committed yet is waited for; the submission then takes the draft out of it", async () => {
    const [outcome, submission] = await inOrder(
      (answered, until) => as("trashSubmit")(trash("trashSubmit", answered), until),
      () => as("trashSubmit")(submit("trashSubmit"), now),
      "app.request_submission",
    );
    expect([outcome, submission]).toEqual(["trashed", "requested"]);
    expect(await stored("trashSubmit")).toMatchObject({
      submissions: 1,
      live_trash: 0,
      trail: ["draft_restored", "draft_trashed"],
    });
  });
});
