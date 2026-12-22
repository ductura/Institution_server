import { createHash } from "node:crypto";

import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { afterEach, expect, it, vi } from "vitest";

import { SHEET_SNAPSHOT, SLIDES_SNAPSHOT } from "../../../test-support/work-snapshots/index.ts";
import { ROUTES } from "../../contracts/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createTeacherSubmittedVersionRoutesFor } from "./index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "E".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const DOCUMENT = "izmisljeni-rad-0001";
/** The label the work goes by while its assignment hides the students. */
const LABEL = "9b2f0c1d-7e6a-4c3b-8d5e-1f2a3b4c5d6e";
const LABELS = { [LABEL]: DOCUMENT };
const STUDENT = "aaaaaaaa-0000-4000-8000-000000000001";
const ASSIGNMENT = "bbbbbbbb-0000-4000-8000-000000000002";
const TEXT = JSON.stringify({
  nodes: [
    {
      children: [{ marks: [], text: "Izmišljeni predani tekst.", type: "text" }],
      id: "a0000000-0000-4000-8000-000000000001",
      type: "paragraph",
    },
  ],
  schemaVersion: 1,
});
const HASH = createHash("sha256").update(TEXT).digest("hex");

let running: Running | undefined;

afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Rows = Record<string, unknown>[];
// Database column names are snake_case; keys are built from pairs.
const workRow = (state: string): Rows => [
  Object.fromEntries([
    ["assignment_id", ASSIGNMENT],
    ["student_id", STUDENT],
    ["state", state],
  ]),
];
type Query = (sql: string, values?: readonly unknown[]) => Promise<Rows>;

async function fixture(query: Query) {
  const spy = vi.fn(query);
  const withActor: WithActor = async (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        const rows = await spy(sql, values);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createTeacherSubmittedVersionRoutesFor({ withActor: withRefs(withActor, LABELS) }),
  });
  const url = (id: string, revision: string) =>
    `http://127.0.0.1:${running!.port}/api/v1/teacher/works/${id}/submitted-versions/${revision}`;
  return { url, spy };
}

type Scenario = {
  work?: Rows;
  submission?: Rows;
  text?: Rows;
};

// The database as the three RPCs answer it for a teacher of the course.
function database(scenario: Scenario = {}): Query {
  return async (sql) => {
    if (sql.includes("app.teacher_work_get")) {
      return scenario.work ?? workRow("predano");
    }
    if (sql.includes("app.assignment_submissions")) {
      return scenario.submission ?? [{ submitted: true, revision: "2" }];
    }
    return scenario.text ?? [{ outcome: "submitted", content_hash: HASH, body: TEXT }];
  };
}

const refusal = (code: string) => Object.assign(new Error("refused"), { code });
const get = (url: string, cookie = true) =>
  fetch(url, cookie ? { headers: { cookie: COOKIE } } : {});

const problem = (requestId: unknown) => ({
  error: "not_found",
  code: "not_found",
  messageKey: "errors.notFound",
  status: 404,
  requestId,
});
/** The 404 of a caller who may not read the work: byte for byte the plain one, no reason. */
async function expectPlainNotFound(response: Response) {
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual(problem(expect.any(String)));
}
/** The 404 of a caller who may read the work, for a revision that is not its live submission. */
async function expectNotSubmitted(response: Response) {
  expect(response.status).toBe(404);
  const body: unknown = await response.json();
  expect(body).toEqual({ ...problem(expect.any(String)), reason: "revision_not_submitted" });
  const spec = ROUTES.find(
    (route) => route.id === "teacher.work.submitted-version.get",
  )!.errors.find((e) => e.status === 404)!;
  expect(Value.Check(spec.body as TSchema, body)).toBe(true);
}

it("gives the submitted revision to a teacher of the course", async () => {
  const { url, spy } = await fixture(database());
  const response = await get(url(DOCUMENT, "2"));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ revision: 2, document: TEXT });
  expect(spy).toHaveBeenCalledWith(expect.stringContaining("app.teacher_work_get("), [DOCUMENT]);
  expect(spy).toHaveBeenCalledWith(expect.stringContaining("collaboration.read_live_state("), [
    DOCUMENT,
  ]);
});

it("reads the work its label names, by its own id", async () => {
  const { url, spy } = await fixture(database());
  expect((await get(url(LABEL, "2"))).status).toBe(200);
  expect(spy).toHaveBeenCalledWith(expect.stringContaining("app.teacher_work_get("), [DOCUMENT]);
  expect(spy.mock.calls.some(([, values]) => values?.includes(LABEL))).toBe(false);
});

it("answers 404 for a teacher of another course (the work is not readable)", async () => {
  const { url, spy } = await fixture(database({ work: [] }));
  // Whatever the revision, the answer never says that the work exists (C-23).
  for (const revision of ["1", "2", "3"])
    await expectPlainNotFound(await get(url(DOCUMENT, revision)));
  // No text is read, so nothing is logged and nothing leaks.
  expect(spy).toHaveBeenCalledTimes(3);
  expect(spy.mock.calls.every(([sql]) => sql.includes("app.teacher_work_get("))).toBe(true);
});

it("answers 404 when the database refuses the read of the text (the student of the work)", async () => {
  const { url } = await fixture(async (sql, values) => {
    if (sql.includes("read_live_state")) throw refusal("ZD403");
    return database()(sql, values);
  });
  await expectPlainNotFound(await get(url(DOCUMENT, "2")));
});

it("answers 404 revision_not_submitted for a readable work that was not submitted", async () => {
  const notSubmitted = await fixture(
    database({
      work: workRow("nije_predano"),
    }),
  );
  await expectNotSubmitted(await get(notSubmitted.url(DOCUMENT, "2")));
  expect(notSubmitted.spy).toHaveBeenCalledTimes(1);
  await running?.close();

  const noRow = await fixture(database({ submission: [{ submitted: false, revision: null }] }));
  await expectNotSubmitted(await get(noRow.url(DOCUMENT, "2")));
});

it("answers 404 revision_not_submitted for a revision that is not the submitted one", async () => {
  const { url, spy } = await fixture(database());
  await expectNotSubmitted(await get(url(DOCUMENT, "1")));
  await expectNotSubmitted(await get(url(DOCUMENT, "3")));
  // The text is read only for the submitted revision.
  expect(spy).not.toHaveBeenCalledWith(
    expect.stringContaining("read_live_state"),
    expect.anything(),
  );
});

it("answers 404 revision_not_submitted when the text is a live text, not the submission", async () => {
  const { url } = await fixture(
    database({ text: [{ outcome: "state", content_hash: HASH, body: TEXT }] }),
  );
  await expectNotSubmitted(await get(url(DOCUMENT, "2")));
});

it("answers 503 when the text does not match its hash or is unavailable", async () => {
  const bad = await fixture(
    database({ text: [{ outcome: "submitted", content_hash: "0".repeat(64), body: TEXT }] }),
  );
  expect((await get(bad.url(DOCUMENT, "2"))).status).toBe(503);
  await running?.close();

  const gone = await fixture(
    database({ text: [{ outcome: "unavailable", content_hash: null, body: null }] }),
  );
  expect((await get(gone.url(DOCUMENT, "2"))).status).toBe(503);
  await running?.close();

  const broken = await fixture(async () => {
    throw new Error("database down");
  });
  expect((await get(broken.url(DOCUMENT, "2"))).status).toBe(503);
});

it("answers 401 without a session and when the database says so", async () => {
  const { url } = await fixture(database());
  expect((await get(url(DOCUMENT, "2"), false)).status).toBe(401);
  await running?.close();

  const refused = await fixture(async () => {
    throw refusal("ZD401");
  });
  expect((await get(refused.url(DOCUMENT, "2"))).status).toBe(401);
});

it("answers 422 for a bad revision and 404 for a malformed work id", async () => {
  const { url, spy } = await fixture(database());
  for (const revision of ["0", "-1", "01", "abc", "1.5", "99999999999999999"]) {
    expect((await get(url(DOCUMENT, revision))).status).toBe(422);
  }
  await expectPlainNotFound(await get(url("x".repeat(300), "2")));
  expect(spy).not.toHaveBeenCalled();
});

it("answers 404 revision_not_submitted when the submission changed while the text was read", async () => {
  let checks = 0;
  const { url } = await fixture(async (sql, values) => {
    if (sql.includes("app.assignment_submissions")) {
      checks += 1;
      return [{ submitted: true, revision: checks === 1 ? "2" : "3" }];
    }
    return database()(sql, values);
  });
  await expectNotSubmitted(await get(url(DOCUMENT, "2")));
});

// ARH-SRV-11: a submitted deck or spreadsheet is verified as its own kind.
it.each([
  ["slides", SLIDES_SNAPSHOT, { documentKind: "slides", workKind: "slides" }],
  ["spreadsheet", SHEET_SNAPSHOT, { workKind: "spreadsheet" }],
] as const)("gives a submitted %s work with its kind", async (_kind, body, kinds) => {
  const hash = createHash("sha256").update(body).digest("hex");
  const row = { outcome: "submitted", ...Object.fromEntries([["content_hash", hash]]), body };
  const { url } = await fixture(database({ text: [row] }));
  const response = await get(url(DOCUMENT, "2"));
  expect(response.status).toBe(200);
  const json: unknown = await response.json();
  expect(json).toStrictEqual({ revision: 2, document: body, ...kinds });
  const contract = ROUTES.find((route) => route.id === "teacher.work.submitted-version.get")!;
  const success = contract.responses.find((answer) => answer.status === 200)!;
  expect(Value.Check(success.body as TSchema, json)).toBe(true);
  await running?.close();

  const tampered = { ...row, ...Object.fromEntries([["content_hash", HASH]]) };
  const second = await fixture(database({ text: [tampered] }));
  expect((await get(second.url(DOCUMENT, "2"))).status).toBe(503);
});
