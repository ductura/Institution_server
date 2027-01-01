// EF-14: the three submission-reflection routes on a real server over the real
// database (migration 20270101002000): a student reflects once on a submission,
// with a comment thread of that work, and the teacher reads the same; everyone
// else reads 404 (C-23). Only the invented people and assignments of
// db/main/tests are used.
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { createSubmissionReflectionsPort, type WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, type Running, startServer } from "../index.ts";
import { createSubmissionReflectionRoutes } from "./index.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`../../../db/main/tests/fixtures/${name}`, import.meta.url), "utf8");
const institution = fixture("institution.inc");
const evidence = fixture("evidence-acceptance.inc").replace(/^\\ir institution\.inc\r?\n/mu, "");
const ORIGIN = "https://ductura.example.invalid";
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const Z3 = "00000000-0000-4000-8000-0000000000a3";
const KEY = "00000000-0000-4000-8000-000000568021";

/** The one submission of Ana's work; the database may hold rows of other suites. */
const SUBMISSION = `SELECT s.id::text AS id FROM evidence.submission s
  JOIN evidence.submission_request r ON r.id = s.submission_request_id WHERE r.document_id = 'doc-a'`;

let db: TestDatabase;
let server: Running | undefined;
let base = "";

// Fixture writes and reads share the rollback-only test transaction; the harness undoes a refused query alone.
const withActor: WithActor = async (token, run) => {
  await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
  await db.exec("SET LOCAL ROLE ductus_app");
  try {
    return await run({
      async query<Row>(text: string, values?: readonly unknown[]) {
        const { rows } = await db.query<Row>(text, [...(values ?? [])]);
        return { rows, rowCount: rows.length };
      },
    });
  } finally {
    await db.exec("RESET ROLE");
  }
};

/** One statement of the web role with the person's session; its single value. */
const ask = async (person: string, sql: string): Promise<string | null> =>
  (await db.query<{ value: string | null }>("SELECT pg_temp.ask($1, $2) AS value", [person, sql]))
    .rows[0]!.value;

beforeEach(async () => {
  db = await createTestDatabase("main", { authority: true });
  await db.exec(institution);
  await db.exec(evidence);
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createSubmissionReflectionRoutes(createSubmissionReflectionsPort(withActor)),
  });
  base = `http://127.0.0.1:${server.port}/api/v1`;
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  await db.close();
});

/** Ana's recorded submission and a published comment thread of her work. */
async function submitted(): Promise<{ submissionId: string; threadId: string }> {
  const { rows } = await db.query<{ outcome: string }>(
    `SELECT pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0, repeat('a', 64),
       '{"schemaVersion":5,"content":[]}', repeat('b', 64)) AS outcome`,
  );
  expect(rows[0]!.outcome).toBe("reserved");
  expect(await ask("ana", "SELECT outcome FROM app.request_submission('doc-a', 1)")).toBe(
    "requested",
  );
  const request = await db.query<{ id: string; content_hash: string }>(
    "SELECT id::text AS id, content_hash FROM evidence.submission_request WHERE document_id = 'doc-a'",
  );
  const { id, content_hash: hash } = request.rows[0]!;
  expect(await ask("ana", `SELECT outcome FROM app.record_submission('${id}', '${hash}')`)).toBe(
    "recorded",
  );
  const threadId = "00000000-0000-4000-8000-00000000e101";
  await db.exec(`SET LOCAL ROLE ductus_identity;
    INSERT INTO collaboration.comment_thread (id, institution_id, document_id, assignment_id, owner_id, created_by)
    VALUES ('${threadId}', pg_temp.id('fak_a'), 'doc-a', '${Z1}', pg_temp.id('ana'), pg_temp.id('vesna'));
    INSERT INTO collaboration.comment (thread_id, institution_id, position, author_id, author_role, body, published_at)
    VALUES ('${threadId}', pg_temp.id('fak_a'), 1, pg_temp.id('vesna'), 'teacher', 'Dopuni uvod.', now());
    RESET ROLE`);
  const { rows: stored } = await db.query<{ id: string }>(SUBMISSION);
  return { submissionId: stored[0]!.id, threadId };
}

const idOf = async (person: string) =>
  (await db.query<{ id: string }>("SELECT pg_temp.id($1)::text AS id", [person])).rows[0]!.id;

async function call(person: string, path: string, body?: unknown) {
  const { rows } = await db.query<{ token: string }>("SELECT token FROM tok WHERE name = $1", [
    person,
  ]);
  const res = await fetch(`${base}${path}`, {
    headers: {
      cookie: `__Host-ductus_session=${rows[0]!.token}`,
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
const own = (person: string, body?: unknown, assignment = Z1) =>
  call(person, `/student/assignments/${assignment}/submission-reflections`, body);
const ofStudent = (person: string, student: string) =>
  call(person, `/teacher/assignments/${Z1}/students/${student}/submission-reflections`);

describe("a reflection on a submission, over the real database", () => {
  it("is written once with its comment thread, and both read the same", async () => {
    const { submissionId, threadId } = await submitted();
    expect(await own("ana")).toEqual({ status: 200, body: { reflections: [] } });
    const body = {
      submissionId,
      text: "Preradila sam uvod.\nDodala sam dva izvora.",
      threadIds: [threadId],
      requestKey: KEY,
    };
    const stored = { attempt: 1, revision: 1, text: body.text, threadIds: [threadId] };
    expect(await own("ana", body)).toEqual({ status: 201, body: stored });
    expect(await own("ana", body)).toEqual({ status: 201, body: stored });
    const other = await own("ana", { ...body, text: "Nešto drugo." });
    expect([other.status, other.body.code]).toEqual([409, "conflict"]);
    const second = await own("ana", {
      ...body,
      text: "Nešto drugo.",
      requestKey: "00000000-0000-4000-8000-000000568022",
    });
    expect([second.status, second.body.code]).toEqual([409, "conflict"]);
    expect(await own("ana")).toEqual({ status: 200, body: { reflections: [stored] } });
    expect(await ofStudent("vesna", await idOf("ana"))).toEqual({
      status: 200,
      body: { reflections: [stored] },
    });
  });

  it("a thread that is not of the work is 422 and stores nothing", async () => {
    const { submissionId } = await submitted();
    const got = await own("ana", {
      submissionId,
      text: "Preradila sam uvod.",
      threadIds: [KEY],
      requestKey: KEY,
    });
    expect([got.status, got.body.code]).toEqual([422, "invalid_input"]);
    expect((await own("ana")).body).toEqual({ reflections: [] });
  });

  it("everyone else reads and writes 404", async () => {
    const { submissionId } = await submitted();
    const ana = await idOf("ana");
    for (const person of ["marko", "petra", "iva", "ana", "dora", "tomo"]) {
      const got = await ofStudent(person, ana);
      expect([person, got.status, got.body.code]).toEqual([person, 404, "not_found"]);
    }
    const body = { submissionId, text: "Tuđe.", threadIds: [], requestKey: KEY };
    for (const [person, assignment] of [
      ["dora", Z1],
      ["vesna", Z1],
      ["tomo", Z1],
      ["ana", Z3],
    ] as const) {
      const got = await own(person, body, assignment);
      expect([person, got.status, got.body.code]).toEqual([person, 404, "not_found"]);
    }
  });
});
