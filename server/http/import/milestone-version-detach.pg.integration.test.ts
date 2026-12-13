// PROC-KT-SRV-NASTAVAK on a real server over the real RPCs (20261223530000, contract
// docs/contracts/milestone-versions-v1.md). The three routes that remove milestones
// (teacher.assignment-milestones.put, work.milestones.delete over app.delete_work_milestone,
// work.milestone-plan.apply-template.post) answer 409 only for a milestone whose version a
// teacher sees, and the 409 carries nothing of the version; a version the teacher does not
// see is left without a milestone. A teacher sees the confirmed versions sent for review or
// of a submitted work, and the read of the contents is logged. The rules themselves are
// db/main/tests/358-milestone-version-detach.sql; this checks the edge end to end. Only the
// fixtures of db/main/tests (invented people and texts): Vesna teaches Z1, Ana's doc-a is her
// work in Z1, Marko mentors Ana's work in zm1, Iva administers the institution, Dora is
// another student.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";

import { afterEach, beforeEach, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import {
  createAssignmentMilestonesStore,
  createMilestoneVersions,
  type WithActor,
} from "../../database/index.ts";

import { createDatabases, createLayers, type Running, startServer } from "../index.ts";
import { createAssignmentMilestonesRoutes } from "../assignment-milestones/index.ts";
import { createMilestoneTemplateRoutesFor } from "../milestone-template/index.ts";
import { createWorkMilestonesRoutesFor } from "../work-milestones/index.ts";
import { createMilestoneVersionRoutesFor } from "./milestone-versions.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const fixture = (name: string) =>
  readFileSync(new URL(name, FIXTURES), "utf8").replace(/^\\ir .*\r?\n/gmu, "");
const ORIGIN = "https://ductura.example.invalid";
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const ZM1 = "00000000-0000-4000-8000-0000000000b1";
const version = (n: number) =>
  `0c5c2a7e-3f1d-4c8e-9a6b-0000000002${n.toString(16).padStart(2, "0")}`;

let db: TestDatabase;
let server: Running | undefined;
const tokens = new Map<string, string>();

beforeEach(async () => {
  db = await createTestDatabase("main", { authority: true });
  await db.exec(fixture("institution.inc"));
  await db.exec(fixture("evidence-acceptance.inc"));
  await db.exec("SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED");
  await db.exec(fixture("mentorship.inc"));
  await db.exec(
    "SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE",
  );
  const { rows } = await db.query<{ name: string; token: string }>("SELECT name, token FROM tok");
  for (const row of rows) tokens.set(row.name, row.token);
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  await db.close();
});

const token = (name: string) => tokens.get(name)!;

// Fixture writes and reads share the rollback-only test transaction.
const withActor: WithActor = async (actorToken, run) => {
  await db.query("SELECT set_config('app.session_token', $1, true)", [actorToken]);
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

type Answer = { status: number; body: Record<string, unknown> };
async function call(
  method: "GET" | "PUT" | "POST" | "DELETE",
  path: string,
  actor: string,
  body?: unknown,
) {
  server ??= await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [
      ...createAssignmentMilestonesRoutes(createAssignmentMilestonesStore(withActor)),
      ...createWorkMilestonesRoutesFor({ withActor }),
      ...createMilestoneTemplateRoutesFor({ withActor }),
      ...createMilestoneVersionRoutesFor({ withActor }),
    ],
  });
  return new Promise<Answer>((resolve, reject) => {
    const headers: Record<string, string> = { cookie: `__Host-ductus_session=${token(actor)}` };
    if (method !== "GET")
      Object.assign(headers, { origin: ORIGIN, "sec-fetch-site": "same-origin" });
    if (body !== undefined) headers["content-type"] = "application/json";
    const req = httpRequest(
      { host: "127.0.0.1", port: server!.port, path, method, headers },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (text += chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: text === "" ? {} : JSON.parse(text) }),
        );
      },
    );
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function at(offset: string): Promise<string> {
  const { rows } = await db.query<{ at: Date }>("SELECT now() + $1::interval AS at", [offset]);
  return rows[0]!.at.toISOString();
}

/** Ana prepares a version of a work against a milestone and, unless told not to, confirms it. */
async function upload(documentId: string, milestoneId: string, versionId: string, confirm = true) {
  const versions = createMilestoneVersions(withActor);
  const content = `{"nodes":[{"children":[{"marks":[],"text":"Izmišljena verzija ${versionId.slice(-2)}","type":"text"}],"id":"n1","type":"paragraph"}],"schemaVersion":2,"sources":[]}`;
  const sha = createHash("sha256").update(content).digest("hex");
  const prepared = await versions.prepare(token("ana"), {
    documentId,
    milestoneId,
    versionId,
    fileFormat: "docx",
    rawByteLength: 4821,
    content,
    contentSha256: sha,
  });
  expect(prepared).toMatchObject({ status: "prepared" });
  if (confirm)
    expect(
      await versions.confirm(token("ana"), documentId, milestoneId, versionId, sha),
    ).toMatchObject({ status: "confirmed" });
}
const share = (documentId: string, milestoneId: string, versionId: string) =>
  call(
    "POST",
    `/api/v1/works/${documentId}/milestones/${milestoneId}/versions/${versionId}/share`,
    "ana",
    {},
  );
const listed = async (actor: string, documentId = "doc-a") => {
  const answer = await call("GET", `/api/v1/works/${documentId}/milestone-versions`, actor);
  expect(answer.status).toBe(200);
  return (answer.body as { versions: { versionId: string; milestoneId: string }[] }).versions
    .map((v) => v.versionId)
    .sort();
};
const milestonesUrl = `/api/v1/teacher/assignments/${Z1}/milestones`;
type Listed = { milestones: { id: string }[] };
/** The plain 409 of the contract: the standard problem fields and nothing of a version. */
function expectPlainConflict(answer: Answer): void {
  expect(answer).toMatchObject({
    status: 409,
    body: { code: "conflict", error: "conflict", messageKey: "errors.conflict", status: 409 },
  });
  expect(Object.keys(answer.body).sort()).toEqual([
    "code",
    "error",
    "messageKey",
    "requestId",
    "status",
  ]);
}

it("lets the course teacher remove milestones whose versions she does not see, and refuses without a detail otherwise", async () => {
  const put = await call("PUT", milestonesUrl, "vesna", {
    milestones: [
      { title: "Izmišljeni nacrt", dueAt: await at("5 days") },
      { title: "Izmišljeno poglavlje", dueAt: await at("10 days") },
    ],
  });
  const [m1, m2] = (put.body as Listed).milestones.map((m) => m.id);
  await upload("doc-a", m1!, version(1), false);
  await upload("doc-a", m2!, version(2));

  // An unconfirmed and an unsent version: the teacher sees neither, so they keep nothing.
  expect(await listed("vesna")).toEqual([]);
  expect(await call("PUT", milestonesUrl, "vesna", { milestones: [] })).toEqual({
    status: 200,
    body: { milestones: [] },
  });
  expect(await listed("ana")).toEqual([version(2)]);
  expect(await share("doc-a", m2!, version(2))).toMatchObject({
    status: 404,
    body: { code: "not_found" },
  });
  expect(await listed("vesna")).toEqual([]);

  // A version sent for review keeps its milestone; the 409 is the plain conflict.
  const again = await call("PUT", milestonesUrl, "vesna", {
    milestones: [{ title: "Izmišljena etapa", dueAt: await at("5 days") }],
  });
  const m3 = (again.body as Listed).milestones[0]!.id;
  await upload("doc-a", m3, version(3));
  expect(await share("doc-a", m3, version(3))).toMatchObject({ status: 200 });
  expect(await listed("vesna")).toEqual([version(3)]);
  expectPlainConflict(await call("PUT", milestonesUrl, "vesna", { milestones: [] }));
  expect(await call("GET", milestonesUrl, "vesna")).toEqual(again);
});

it("shows the teacher the confirmed versions of a submitted work, logs her comparison and keeps their milestone", async () => {
  const put = await call("PUT", milestonesUrl, "vesna", {
    milestones: [{ title: "Izmišljeni nacrt", dueAt: await at("5 days") }],
  });
  const m1 = (put.body as Listed).milestones[0]!.id;
  await upload("doc-a", m1, version(1));
  await upload("doc-a", m1, version(2));
  await upload("doc-a", m1, version(3), false);
  const compare = (from: number, to: number) =>
    call(
      "GET",
      `/api/v1/works/doc-a/milestone-versions/compare?from=${version(from)}&to=${version(to)}`,
      "vesna",
    );
  const logged = async () =>
    (
      await db.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM audit.access_log WHERE document_id = 'doc-a'",
      )
    ).rows[0]!.count;

  expect(await listed("vesna")).toEqual([]);
  expect(await compare(1, 2)).toMatchObject({ status: 404 });
  expect(await logged()).toBe(0);

  // Ana submits her work (the fixture's commit, request and record, as db/main/tests 066).
  await db.exec(`SELECT pg_temp.call('ana', 'pkg-a', 'request-1', pg_temp.descriptor(), 0,
    repeat('a', 64), repeat('d', 64), repeat('b', 64))`);
  await db.exec(
    `SELECT pg_temp.ask('ana', $$ SELECT outcome FROM app.request_submission('doc-a', 1) $$)`,
  );
  const { rows } = await db.query<{ outcome: string }>(
    `SELECT pg_temp.ask('ana', format('SELECT outcome FROM app.record_submission(%L::uuid, %L)',
       (SELECT id::text FROM evidence.submission_request WHERE document_id = 'doc-a'), pg_temp.h('d'))) AS outcome`,
  );
  expect(rows[0]!.outcome).toBe("recorded");

  expect(await listed("vesna")).toEqual([version(1), version(2)]);
  expect(await listed("vesna")).toEqual(await listed("ana"));
  expect(await call("GET", "/api/v1/works/doc-a/milestone-versions", "dora")).toMatchObject({
    status: 404,
  });
  expect((await compare(1, 2)).status).toBe(200);
  expect(await compare(1, 3)).toMatchObject({ status: 404 });
  expect(await logged()).toBe(1);
  expectPlainConflict(await call("PUT", milestonesUrl, "vesna", { milestones: [] }));
});

it("lets the mentor delete a milestone and apply the template over unsent versions, and refuses both for a sent one", async () => {
  const opened = await withActor(token("ana"), (tx) =>
    tx.query<{ outcome: string }>("SELECT outcome FROM app.open_student_work($1::uuid)", [ZM1]),
  );
  expect(opened.rows[0]!.outcome).toBe("opened");
  const { rows: docs } = await db.query<{ id: string }>(
    `SELECT d.id FROM evidence.document d JOIN evidence.project p ON p.id = d.project_id
      WHERE p.principal_id = pg_temp.id('ana') AND p.assignment_id = pg_temp.id('zm1')`,
  );
  const work = docs[0]!.id;
  const m7 = "0c5c2a7e-3f1d-4c8e-9a6b-0000000003e7";
  const m8 = "0c5c2a7e-3f1d-4c8e-9a6b-0000000003e8";
  await db.exec(`SET LOCAL ROLE ductus_identity;
    INSERT INTO institution.work_milestone (id, institution_id, assignment_id, position, title) VALUES
      ('${m7}', pg_temp.id('fak_a'), pg_temp.id('zm1'), 1, 'Izmišljena etapa sedam'),
      ('${m8}', pg_temp.id('fak_a'), pg_temp.id('zm1'), 2, 'Izmišljena etapa osam');
    RESET ROLE;`);
  await upload(work, m7, version(7));
  await upload(work, m8, version(8), false);

  expect(await listed("marko", work)).toEqual([]);
  expect(await call("DELETE", `/api/v1/works/${work}/milestones/${m7}`, "marko")).toEqual({
    status: 204,
    body: {},
  });
  await withActor(token("iva"), (tx) =>
    tx.query("SELECT app.publish_milestone_template(0, false, $1::jsonb)", [
      JSON.stringify([{ title: "Izmišljena tema", submits: "topic_text", relativeDue: 14 }]),
    ]),
  );
  const applied = await call(
    "POST",
    `/api/v1/works/${work}/milestone-plan/apply-template`,
    "marko",
  );
  expect(applied.status).toBe(200);
  const plan = (applied.body as { milestones: { id: string }[] }).milestones;
  expect(plan).toHaveLength(1);
  expect(await listed("ana", work)).toEqual([version(7)]);

  const fromTemplate = plan[0]!.id;
  await upload(work, fromTemplate, version(9));
  expect(await share(work, fromTemplate, version(9))).toMatchObject({ status: 200 });
  expect(await listed("marko", work)).toEqual([version(9)]);
  expectPlainConflict(
    await call("POST", `/api/v1/works/${work}/milestone-plan/apply-template`, "marko"),
  );
  expectPlainConflict(
    await call("DELETE", `/api/v1/works/${work}/milestones/${fromTemplate}`, "marko"),
  );
});
