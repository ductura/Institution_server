// ARH-S9a: GET /api/v1/works/{documentId}/review-flags over real PostgreSQL with RLS,
// a ductus_app login and the real createWithActor, through the mounted route. The
// other PostgreSQL test of this reader has its own withActor, which let a DO block
// through that the server refuses: every teacher got 503. Every person, token and
// text is invented; random ids of one random institution, removed afterwards.
import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createReviewFlagsReader, createWithActor } from "../../server/database/index.ts";
import {
  createDatabases,
  createLayers,
  createReviewFlagsRouteFor,
  type Running,
  startServer,
} from "../../server/http/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  ADMIN_URL,
  "The review flags test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
const app = new pg.Pool({
  connectionString: process.env.APP_DATABASE_URL,
  max: 4,
  application_name: `it_review_flags_${suffix}`,
});
const withActor = createWithActor(app);
const read = createReviewFlagsReader(withActor);

const institutionId = randomUUID();
const courseId = randomUUID();
const assignmentId = randomUUID();
const HASH = "a".repeat(64);
// Vesna teaches the course; Petra is a teacher with no relation to it. Ana, Marko and
// Iva have a work each; Iva then leaves the course.
const names = ["vesna", "petra", "ana", "marko", "iva"] as const;
type Name = (typeof names)[number];
const students = ["ana", "marko", "iva"] as const;
const people = Object.fromEntries(
  names.map((name) => [name, { id: randomUUID(), token: randomBytes(32).toString("base64url") }]),
) as Record<Name, { id: string; token: string }>;
const work = (name: (typeof students)[number]) => `doc-${name}-${suffix}`;
let server: Running;

async function record(name: (typeof students)[number], typed: number, pasted: number) {
  await withActor(people[name].token, async (tx) => {
    await tx.query("SELECT app.work_origin_record($1, 'typed', $2)", [work(name), typed]);
    await tx.query("SELECT app.work_origin_record($1, 'pasted_unknown', $2)", [work(name), pasted]);
    await tx.query("SELECT app.input_rhythm_record($1, $2::integer[])", [
      work(name),
      [100, 200, 300],
    ]);
  });
}

beforeAll(async () => {
  const client = await admin.connect();
  try {
    const q = (text: string, values: unknown[] = []) => client.query(text, values);
    await q("BEGIN");
    await q("SET CONSTRAINTS ALL DEFERRED");
    await q("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
      institutionId,
      `it-review-flags-${suffix}`,
    ]);
    for (const name of names) {
      const { id, token } = people[name];
      await q(
        `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, institutionId, `https://issuer-${suffix}.test`, name, `${name}@${suffix}.example`],
      );
      await q(
        `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
         VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
        [token, id, institutionId],
      );
    }
    for (const name of ["vesna", "petra"] as const)
      await q(
        "INSERT INTO institution.institution_role (institution_id, user_id, role, confirmed_at) VALUES ($1, $2, 'teacher', now())",
        [institutionId, people[name].id],
      );
    await q(
      `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
       VALUES ($1, $2, $3, '2026/2027', 'partially_allowed', $4)`,
      [courseId, institutionId, `Izmisljeni kolegij ${suffix}`, people.vesna.id],
    );
    for (const name of ["vesna", ...students] as const)
      await q(
        "INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES ($1, $2, $3, $4)",
        [courseId, institutionId, people[name].id, name === "vesna" ? "teacher" : "student"],
      );
    await q(
      "INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by) VALUES ($1, $2, $3, 1, $4)",
      [assignmentId, courseId, institutionId, people.vesna.id],
    );
    await q(
      `INSERT INTO institution.assignment_version
         (assignment_id, version_no, title, instructions, work_type, opens_at, due_at, ai_policy,
          ai_purposes, evidence_profile, import_allowed, created_by)
       VALUES ($1, 1, 'Izmisljeni zadatak', 'Sinteticki zadatak.', 'essay', now() - interval '1 day', now() + interval '1 day',
               'partially_allowed', ARRAY[]::text[], 'extended', false, $2)`,
      [assignmentId, people.vesna.id],
    );
    for (const name of students) {
      const { id } = people[name];
      const document = work(name);
      await q(
        "INSERT INTO institution.notice_acknowledgment (assignment_id, version_no, student_id, institution_id) VALUES ($1, 1, $2, $3)",
        [assignmentId, id, institutionId],
      );
      await q(
        "INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id) VALUES ($1, $2, $3, $4)",
        [`project-${document}`, institutionId, assignmentId, id],
      );
      await q(
        `INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
         VALUES ($1, $2, $3, $4, $5)`,
        [document, institutionId, `project-${document}`, id, HASH],
      );
      await q(
        `INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
         VALUES ($1, $2, 0, $3, $4)`,
        [document, institutionId, id, HASH],
      );
    }
    await q("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  await record("ana", 900, 100);
  await record("marko", 600, 200);
  await record("iva", 500, 500);
  await admin.query("DELETE FROM institution.course_member WHERE course_id = $1 AND user_id = $2", [
    courseId,
    people.iva.id,
  ]);
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    databases: createDatabases(),
    routes: [createReviewFlagsRouteFor({ withActor })],
  });
});

afterAll(async () => {
  await server?.close();
  await app.end();
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    // Disposable synthetic rows only; the append-only triggers stay active in normal operation.
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query("DELETE FROM institution.assignment_version WHERE assignment_id = $1", [
      assignmentId,
    ]);
    // Every table with an institution_id: the writes above go through RPCs that also log.
    const tables = await client.query<{ name: string }>(
      `SELECT format('%I.%I', n.nspname, c.relname) AS name
         FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
        WHERE c.relkind = 'r' AND a.attname = 'institution_id' AND NOT a.attisdropped
          AND a.atttypid = 'uuid'::regtype
          AND n.nspname IN ('institution', 'evidence', 'collaboration', 'audit', 'identity')`,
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
});

const get = async (name: Name, document: string) => {
  const answer = await fetch(
    `http://127.0.0.1:${server.port}/api/v1/works/${encodeURIComponent(document)}/review-flags`,
    { headers: { cookie: `__Host-ductus_session=${people[name].token}` } },
  );
  return { status: answer.status, body: (await answer.json()) as Record<string, unknown> };
};

describe("the review flags of a work, over the real createWithActor", () => {
  it("the teacher of the course reads the facts of the work and of the class", async () => {
    const answer = await read(people.vesna.token, work("ana"));
    expect(answer).toMatchObject({
      status: "ok",
      own: { pastedPercent: 10, medianGapMs: 200, changes: 2 },
    });
    // Iva left the course: her work is refused by itself and does not count.
    if (answer.status !== "ok") throw new Error(answer.status);
    expect(
      [...answer.classmates].sort((a, b) => (a.pastedPercent ?? 0) - (b.pastedPercent ?? 0)),
    ).toEqual([
      { pastedPercent: 10, medianGapMs: 200, changes: 2 },
      { pastedPercent: 25, medianGapMs: 200, changes: 2 },
    ]);
  });

  it("the route answers the teacher 200", async () => {
    expect(await get("vesna", work("ana"))).toMatchObject({
      status: 200,
      body: { flags: expect.any(Array) },
    });
  });

  it("the student, a classmate and a teacher without a relation get 404", async () => {
    for (const name of ["ana", "marko", "petra"] as const)
      expect((await get(name, work("ana"))).status).toBe(404);
  });

  it("the class function itself refuses everyone but the teacher", async () => {
    const codeOf = (token: string) =>
      withActor(token, (tx) =>
        tx.query("SELECT * FROM app.review_flag_class_facts($1)", [work("ana")]),
      ).then(
        () => "none",
        (error: unknown) => (error as { code?: string }).code,
      );
    for (const name of ["ana", "marko", "petra"] as const)
      expect(await codeOf(people[name].token)).toBe("ZD403");
    expect(await codeOf(randomBytes(32).toString("base64url"))).toBe("ZD401");
  });
});
