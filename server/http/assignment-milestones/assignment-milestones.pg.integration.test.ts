// FUN-PLANER-SRV over the real database (20261221140000, FUN-PLANER-BAZA): both routes of the
// milestones of a course assignment and the milestone routes of a work, on a real server over
// the real RPCs. The rules themselves are db/main/tests/301-assignment-milestones.sql; this
// checks the edge and the port end to end. Only the fixtures of db/main/tests (invented people
// and texts): institution.inc A Vesna (teacher of K1 and its assignment Z1), B Marko (teacher of
// K2, mentor of zm1), D Ana and E Dora (students of K1; doc-a is Ana's work in Z1), I Petra
// (teacher of another institution).
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";

import { afterEach, beforeEach, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import { createAssignmentMilestonesStore, type WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, type Running, startServer } from "../index.ts";
import { createWorkMilestonesRoutesFor } from "../work-milestones/index.ts";
import { createAssignmentMilestonesRoutes } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const fixture = (name: string) =>
  readFileSync(new URL(name, FIXTURES), "utf8").replace(/^\\ir .*\r?\n/gmu, "");
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "A".repeat(43);
const MARKO = "B".repeat(43);
const ANA = "D".repeat(43);
const DORA = "E".repeat(43);
const PETRA = "I".repeat(43);
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const Z2 = "00000000-0000-4000-8000-0000000000a2";
const ZM1 = "00000000-0000-4000-8000-0000000000b1";

let db: TestDatabase;
let server: Running | undefined;

beforeEach(async () => {
  db = await createTestDatabase("main", { authority: true });
  await db.exec(fixture("institution.inc"));
  await db.exec(fixture("evidence-acceptance.inc"));
  // As db/main/tests 301: mentorship.inc writes an assignment before its first version.
  await db.exec("SET CONSTRAINTS institution.assignment_current_version_institution_fkey DEFERRED");
  await db.exec(fixture("mentorship.inc"));
  await db.exec(
    "SET CONSTRAINTS institution.assignment_current_version_institution_fkey IMMEDIATE",
  );
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  await db.close();
});

// Fixture writes and reads share the rollback-only test transaction.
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

type Answer = { status: number; body: Record<string, unknown> };
async function call(method: "GET" | "PUT" | "POST", path: string, token: string, body?: unknown) {
  server ??= await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: [
      // Without the session activity write: on the one test connection it would run beside
      // the next request (the mounted factory is checked in the HTTP and contract tests).
      ...createAssignmentMilestonesRoutes(createAssignmentMilestonesStore(withActor)),
      ...createWorkMilestonesRoutesFor({ withActor }),
    ],
  });
  return new Promise<Answer>((resolve, reject) => {
    const headers: Record<string, string> = { cookie: `__Host-ductus_session=${token}` };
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

/** An instant of the test transaction (the assignment opens at now()), with its offset. */
async function at(offset: string): Promise<string> {
  const { rows } = await db.query<{ at: Date }>("SELECT now() + $1::interval AS at", [offset]);
  return rows[0]!.at.toISOString();
}
const url = (assignment: string) => `/api/v1/teacher/assignments/${assignment}/milestones`;
type Listed = { milestones: { id: string; title: string; description: string; dueAt: string }[] };

it("lets the course teacher set the milestones the student owner then reads and submits", async () => {
  expect(await call("GET", url(Z1), VESNA)).toEqual({ status: 200, body: { milestones: [] } });
  const first = await at("5 days");
  const put = await call("PUT", url(Z1), VESNA, {
    milestones: [
      { title: "Izmišljeni nacrt", description: "Pola stranice.", dueAt: first },
      { title: "Izmišljeno poglavlje", dueAt: await at("10 days") },
    ],
  });
  expect(put.status).toBe(200);
  const set = (put.body as Listed).milestones;
  expect(set.map((m) => [m.title, m.description])).toEqual([
    ["Izmišljeni nacrt", "Pola stranice."],
    ["Izmišljeno poglavlje", ""],
  ]);
  expect(set[0]!.dueAt).toBe(first);
  expect(await call("GET", url(Z1), VESNA)).toEqual(put);

  // The student owner of a work in Z1 sees them at once.
  const read = await call("GET", "/api/v1/works/doc-a/milestones", ANA);
  expect(read.status).toBe(200);
  expect((read.body as Listed).milestones.map((m) => m.title)).toEqual([
    "Izmišljeni nacrt",
    "Izmišljeno poglavlje",
  ]);
  const states = await call("GET", "/api/v1/works/doc-a/milestone-states", ANA);
  expect(states.status).toBe(200);
  expect(
    (states.body as { milestones: { state: string }[] }).milestones.map((m) => m.state),
  ).toEqual(["not_submitted", "not_submitted"]);
  // FUN-ETAPE-PREDAJA-BAZA: the student owner submits a course milestone too.
  const submit = await call("POST", `/api/v1/works/doc-a/milestones/${set[0]!.id}/submit`, ANA);
  expect(submit).toMatchObject({
    status: 200,
    body: { id: set[0]!.id, state: "submitted", everSubmitted: true },
  });

  // Keeping the submitted one by its id, dropping the other.
  const kept = await call("PUT", url(Z1), VESNA, {
    milestones: [{ id: set[0]!.id, title: "Nacrt v2", dueAt: await at("12 days") }],
  });
  expect((kept.body as Listed).milestones.map((m) => [m.id, m.title])).toEqual([
    [set[0]!.id, "Nacrt v2"],
  ]);
  const after = await call("GET", "/api/v1/works/doc-a/milestones", ANA);
  expect((after.body as Listed).milestones.map((m) => m.title)).toEqual(["Nacrt v2"]);
});

// FUN-ETAPE-PREDAJA-SRV: the milestone routes of a work review a course milestone end to end.
// The student owner submits, the course teacher asks for a revision or approves. Whoever has
// another part in the work gets 403; whoever has none gets 404, so the work stays hidden.
// The rules are db/main/tests/302-course-milestone-review.sql.
it("lets the course teacher review a course milestone the student owner submits, and nobody else", async () => {
  const put = await call("PUT", url(Z1), VESNA, {
    milestones: [{ title: "Izmišljeni nacrt", dueAt: await at("5 days") }],
  });
  const id = (put.body as Listed).milestones[0]!.id;
  const route = (action: string) => `/api/v1/works/doc-a/milestones/${id}/${action}`;
  const revise = { comment: "Dopuni izmišljeni uvod." };

  // Before the submission: only the student owner may submit.
  expect(await call("POST", route("submit"), VESNA)).toMatchObject({
    status: 403,
    body: { code: "forbidden" },
  });
  for (const token of [DORA, MARKO, PETRA])
    expect(await call("POST", route("submit"), token)).toMatchObject({
      status: 404,
      body: { code: "not_found" },
    });
  expect(await call("POST", route("approve"), VESNA, {})).toMatchObject({
    status: 409,
    body: { code: "conflict" },
  });

  expect(await call("POST", route("submit"), ANA)).toMatchObject({
    status: 200,
    body: { id, state: "submitted" },
  });
  // Once submitted, still only the course teacher reviews it.
  for (const [action, body] of [
    ["request-revision", revise],
    ["approve", {}],
  ] as const) {
    expect(await call("POST", route(action), ANA, body)).toMatchObject({
      status: 403,
      body: { code: "forbidden" },
    });
    for (const token of [DORA, MARKO, PETRA])
      expect(await call("POST", route(action), token, body)).toMatchObject({
        status: 404,
        body: { code: "not_found" },
      });
  }
  expect(await call("POST", route("request-revision"), VESNA, { comment: "   " })).toMatchObject({
    status: 422,
    body: { code: "invalid_input" },
  });

  expect(await call("POST", route("request-revision"), VESNA, revise)).toMatchObject({
    status: 200,
    body: { id, state: "revision_requested", revisionComment: revise.comment },
  });
  expect(await call("POST", route("submit"), ANA)).toMatchObject({
    status: 200,
    body: { state: "submitted", revisionComment: null },
  });
  expect(await call("POST", route("approve"), VESNA, { message: "Dobro." })).toMatchObject({
    status: 200,
    body: { id, state: "approved" },
  });
  expect(await call("POST", route("submit"), ANA)).toMatchObject({ status: 409 });

  // Every transition is an event of the milestone, the refused calls none. One test
  // transaction gives the events one time, so they are compared without their order.
  const { rows } = await db.query<{ kinds: string; actors: number }>(
    `SELECT string_agg(kind, ',' ORDER BY kind) AS kinds, count(DISTINCT actor_id)::int AS actors
       FROM institution.work_milestone_event WHERE milestone_id = $1::uuid`,
    [id],
  );
  expect(rows[0]).toEqual({ kinds: "approved,revision_requested,submitted,submitted", actors: 2 });
});

it("is the same 404 for a student, a teacher of another course or institution, the mentor and an unknown assignment", async () => {
  const list = { milestones: [{ title: "Tuđa etapa", dueAt: await at("5 days") }] };
  for (const token of [ANA, DORA, MARKO, PETRA]) {
    expect(await call("GET", url(Z1), token)).toMatchObject({
      status: 404,
      body: { code: "not_found" },
    });
    expect(await call("PUT", url(Z1), token, list)).toMatchObject({ status: 404 });
  }
  expect((await call("GET", url(Z2), VESNA)).status).toBe(404);
  // The mentor of a mentorship assignment does not set its milestones here.
  expect((await call("GET", url(ZM1), MARKO)).status).toBe(404);
  expect((await call("PUT", url(ZM1), MARKO, { milestones: [] })).status).toBe(404);
  expect((await call("GET", url("00000000-0000-4000-8000-0000000003ff"), VESNA)).status).toBe(404);
  expect((await call("GET", url("nije-uuid"), VESNA)).status).toBe(404);
  expect(await call("GET", url(Z1), VESNA)).toEqual({ status: 200, body: { milestones: [] } });
});

it("answers 422 for a deadline the database refuses and 409 for removing a milestone with a state", async () => {
  for (const dueAt of [await at("-1 day"), await at("31 days")]) {
    expect(
      await call("PUT", url(Z1), VESNA, { milestones: [{ title: "Izvan roka", dueAt }] }),
    ).toMatchObject({ status: 422, body: { code: "invalid_input" } });
  }
  expect(
    await call("PUT", url(Z1), VESNA, {
      milestones: [
        { title: "Druga", dueAt: await at("6 days") },
        { title: "Prva", dueAt: await at("5 days") },
      ],
    }),
  ).toMatchObject({ status: 422 });
  expect(
    await call("PUT", url(Z1), VESNA, {
      milestones: [{ title: "   ", dueAt: await at("5 days") }],
    }),
  ).toMatchObject({ status: 422 });

  const put = await call("PUT", url(Z1), VESNA, {
    milestones: [{ title: "Nacrt", dueAt: await at("5 days") }],
  });
  const id = (put.body as Listed).milestones[0]!.id;
  // As the test's superuser: a state of Ana's work, as a submission of an earlier rule left it.
  await db.query(
    `INSERT INTO institution.work_milestone_progress (institution_id, document_id, milestone_id, state, submitted_revision, submitted_at)
     VALUES ('00000000-0000-4000-8000-00000000000a', 'doc-a', $1::uuid, 'submitted', 0, now())`,
    [id],
  );
  expect(await call("PUT", url(Z1), VESNA, { milestones: [] })).toMatchObject({
    status: 409,
    body: { code: "conflict" },
  });
  expect(await call("GET", url(Z1), VESNA)).toEqual(put);
});
