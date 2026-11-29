import { createHash, randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor } from "../../server/database/index.ts";
import { execute } from "../../server/http/revision-requests/store.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// SRV-8D dorada-zahtjev-rok (20261221150000): the due date of a revision
// request through the store of POST /api/v1/revision-requests/{action} over
// the real createWithActor and the real RPCs. The teacher sets it on create,
// a due date not after the database's present is ZD422 and writes nothing,
// the student owner reads it back, a transition keeps it, and a student of
// the same institution without a relation to the work is ZD403. Every person,
// course and text is invented; random ids of one random institution, removed
// afterwards. Loopback only.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The revision request due date test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 2 });
const app = new pg.Pool({
  connectionString: process.env.APP_DATABASE_URL,
  max: 4,
  application_name: `it_revision_due_${suffix}`,
});
const withActor = createWithActor(app);

const institutionId = randomUUID();
const courseId = randomUUID();
const assignmentId = randomUUID();
// Iva is a student of the institution with no relation to Ana's work.
const names = ["vesna", "ana", "iva"] as const;
type Name = (typeof names)[number];
const people = Object.fromEntries(
  names.map((name) => [name, { id: randomUUID(), token: randomBytes(32).toString("base64url") }]),
) as Record<Name, { id: string; token: string }>;
const document = `doc-ana-${suffix}`;
const TEXT = `{"nodes":[{"children":[{"text":"Izmisljeni tekst ${suffix}.","type":"text"}],"id":"00000000-0000-4000-8000-000000000001","type":"paragraph"}],"schemaVersion":1}`;
const HASH = createHash("sha256").update(TEXT, "utf8").digest("hex");
const ANCHOR = {
  nodeId: "0f0e0d0c-0b0a-4000-8000-000000000001",
  quote: "prvi odlomak",
  prefix: "",
  suffix: " teksta",
  startHint: 0,
  endHint: 12,
};
/** A whole UTC minute a day from now. */
const DUE = new Date(Math.floor((Date.now() + 86_400_000) / 60_000) * 60_000).toISOString();
const create = (dueAt?: string) => ({
  anchor: ANCHOR,
  documentId: document,
  instruction: "Izmisljena uputa za doradu.",
  requestedRevision: 1,
  ...(dueAt === undefined ? {} : { dueAt }),
});
const as = (name: Name, action: Parameters<typeof execute>[1], input: Record<string, unknown>) =>
  withActor(people[name].token, (tx) => execute(tx, action, input));
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "none",
    (error: unknown) => (error as { code?: string }).code,
  );
const requestRows = async () =>
  Number(
    (
      await admin.query<{ n: string }>(
        "SELECT count(*) AS n FROM collaboration.revision_request WHERE institution_id = $1",
        [institutionId],
      )
    ).rows[0]!.n,
  );

beforeAll(async () => {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET CONSTRAINTS ALL DEFERRED");
    await client.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      institutionId,
      `it-revision-due-${suffix}`,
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
    for (const name of ["vesna", "ana"] as const)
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
       VALUES ($1, $2, $3, $4, 1, $5)`,
      [document, institutionId, `project-${document}`, people.ana.id, HASH],
    );
    await client.query(
      `INSERT INTO evidence.document_revision (document_id, institution_id, revision, base_revision, principal_id, content_hash)
       VALUES ($1, $2, 0, NULL, $3, $4), ($1, $2, 1, 0, $3, $5)`,
      [document, institutionId, people.ana.id, "a".repeat(64), HASH],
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
    for (const table of [
      "collaboration.revision_response",
      "collaboration.revision_request_version",
      "collaboration.revision_request",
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

describe("the due date of a revision request, over the real RPCs", () => {
  it("the teacher sets it on create, the student owner reads it, and a transition keeps it", async () => {
    const created = await as("vesna", "create", create(DUE));
    expect(created).toMatchObject({ status: 200, body: { state: "open", due_at: DUE } });
    const { request_id: id, row_seq: seq } = (
      created as unknown as { body: { request_id: string; row_seq: number } }
    ).body;
    const plain = await as("vesna", "create", create());
    expect(plain).toMatchObject({ status: 200, body: { due_at: null } });

    const responded = await as("ana", "respond", {
      expectedSeq: seq,
      explanation: "Izmisljeno objasnjenje.",
      kind: "done",
      requestId: id,
      responseRevision: 1,
    });
    expect(responded).toMatchObject({ status: 200, body: { outcome: "applied" } });

    const listed = await as("ana", "list", { documentId: document });
    const rows = (
      listed as unknown as { body: { requests: { request_id: string; due_at: string | null }[] } }
    ).body.requests;
    expect(rows.find((row) => row.request_id === id)?.due_at).toBe(DUE);
    expect(rows.filter((row) => row.request_id !== id).map((row) => row.due_at)).toEqual([null]);
    // The teacher reads the same due dates (the *_is_own columns differ by reader).
    const dues = (answer: unknown) =>
      (
        answer as { body: { requests: { request_id: string; due_at: string | null }[] } }
      ).body.requests.map((row) => [row.request_id, row.due_at]);
    expect(dues(await as("vesna", "list", { documentId: document }))).toEqual(dues(listed));
  });

  it("a due date not after the present is ZD422 and leaves no request", async () => {
    const before = await requestRows();
    const now = new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString();
    expect(await codeOf(as("vesna", "create", create("2020-01-01T00:00:00.000Z")))).toBe("ZD422");
    expect(await codeOf(as("vesna", "create", create(now)))).toBe("ZD422");
    expect(await requestRows()).toBe(before);
  });

  it("nobody without a relation to the work sets or reads a due date", async () => {
    expect(await codeOf(as("iva", "create", create(DUE)))).toBe("ZD403");
    expect(await codeOf(as("ana", "create", create(DUE)))).toBe("ZD403");
    expect(await codeOf(as("iva", "list", { documentId: document }))).toBe("ZD403");
  });
});
