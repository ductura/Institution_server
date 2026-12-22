import { afterEach, expect, it, vi } from "vitest";

import { SHEET_SNAPSHOT, SLIDES_SNAPSHOT } from "../../../test-support/work-snapshots/index.ts";
import { roundOf, type WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createTeacherSubmissionVersionRoutesFor } from "./index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

// SRV-PREDANO-7: the HTTP adapter of a submitted version and of the reading
// progress per version over a fake transaction. The relation itself is the
// RPCs' (db/main/tests/384-*.sql, teacher-submission-version.pg.integration).
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "E".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const DOCUMENT = "izmisljeni-rad-0001";
/** The label the work goes by while its assignment hides the students. */
const LABEL = "9b2f0c1d-7e6a-4c3b-8d5e-1f2a3b4c5d6e";
const LABELS = { [LABEL]: DOCUMENT };
const HEADERS = { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json" };
const A = "3f6b2c1e-8a4d-4e2f-9b7c-0d1e2f3a4b5c";
const B = "7c9d0e1f-2a3b-4c5d-8e6f-1a2b3c4d5e6f";
const AT = new Date("2026-12-12T09:15:00.000Z");
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const STUDENT = "00000000-0000-4000-8000-000000000104";
const S1 = "00000000-0000-4000-8000-000000000301";
const S2 = "00000000-0000-4000-8000-000000000302";
const TEXT =
  '{"nodes":[{"children":[{"marks":[],"text":"Izmišljena prva runda.","type":"text"}],"id":"a0000000-0000-4000-8000-000000000001","type":"paragraph"}],"schemaVersion":1}';

let running: Running | undefined;

afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Query = (sql: string, values?: readonly unknown[]) => Promise<object[]>;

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
    routes: createTeacherSubmissionVersionRoutesFor({ withActor: withRefs(withActor, LABELS) }),
  });
  const base = `http://127.0.0.1:${running.port}/api/v1/teacher/works/${DOCUMENT}/submission-versions`;
  return { base, spy };
}

async function reset() {
  await running?.close();
  running = undefined;
}

const failing = (code: string) => async () => {
  throw Object.assign(new Error("database said something with input in it"), { code });
};

/** A history: round 1 submitted revision 1 (returned), round 2 submitted revision 2. */
const HISTORY = [
  { kind: "submission", attempt: 1, submissionId: S1, revision: "1" },
  { kind: "submission", attempt: 2, submissionId: S2, revision: "2" },
];

/** The four RPCs of the text read, in order, with overrides. */
function textReads(over: { history?: object[]; after?: object[]; text?: object[] } = {}): Query {
  let historyReads = 0;
  return async (sql) => {
    if (sql.includes("app.teacher_work_get")) {
      return [{ assignmentId: ASSIGNMENT, studentId: STUDENT }];
    }
    if (sql.includes("app.teacher_submission_history")) {
      historyReads += 1;
      return historyReads === 1
        ? (over.history ?? HISTORY)
        : (over.after ?? over.history ?? HISTORY);
    }
    if (sql.includes("app.assignment_submissions")) return [{ submitted: true, revision: "2" }];
    if (sql.includes("app.read_work_export")) {
      return over.text ?? [{ outcome: "found", revision: "1", kind: "saved", body: TEXT }];
    }
    throw new Error(`unexpected ${sql}`);
  };
}

it("names the round of a version: the latest not withdrawn, never a withdrawn one", () => {
  const events = [
    { kind: "submission", attempt: 1, submissionId: S1, revision: "1" },
    { kind: "withdrawal", attempt: 1, submissionId: S1, revision: "1" },
    { kind: "submission", attempt: 2, submissionId: S2, revision: "1" },
  ] as const;
  expect(roundOf(events, 1)).toBe(2);
  expect(roundOf(events.slice(0, 2), 1)).toBeNull();
  expect(roundOf(events, 2)).toBeNull();
  expect(roundOf([], 1)).toBeNull();
});

it("reads an earlier round: its text, its round and that it is not the live one", async () => {
  const { base, spy } = await fixture(textReads());
  const response = await fetch(`${base}/1`, { headers: { cookie: COOKIE } });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ revision: 1, round: 1, current: false, document: TEXT });
  expect(spy.mock.calls.find(([sql]) => sql.includes("read_work_export"))?.[1]).toEqual([
    DOCUMENT,
    1,
  ]);
});

it.each([
  ["slides", SLIDES_SNAPSHOT, { documentKind: "slides", workKind: "slides" }],
  ["spreadsheet", SHEET_SNAPSHOT, { workKind: "spreadsheet" }],
])("reads a submitted version of a %s work with its kind", async (_kind, body, fields) => {
  const { base } = await fixture(
    textReads({ text: [{ outcome: "found", revision: "1", kind: "saved", body }] }),
  );
  const response = await fetch(`${base}/1`, { headers: { cookie: COOKIE } });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    revision: 1,
    round: 1,
    current: false,
    document: body,
    ...fields,
  });
});

it("reads the live submission as current", async () => {
  const { base } = await fixture(
    textReads({ text: [{ outcome: "found", revision: "2", kind: "submitted", body: TEXT }] }),
  );
  const response = await fetch(`${base}/2`, { headers: { cookie: COOKIE } });
  expect(await response.json()).toEqual({ revision: 2, round: 2, current: true, document: TEXT });
});

it("reads the work its label names, by its own id", async () => {
  const { base, spy } = await fixture(
    textReads({ text: [{ outcome: "found", revision: "2", kind: "submitted", body: TEXT }] }),
  );
  const response = await fetch(`${base.replace(DOCUMENT, LABEL)}/2`, {
    headers: { cookie: COOKIE },
  });
  expect(response.status).toBe(200);
  for (const rpc of ["app.teacher_work_get(", "app.read_work_export("]) {
    expect(spy.mock.calls.find(([sql]) => sql.includes(rpc))?.[1]).toContain(DOCUMENT);
  }
  expect(spy.mock.calls.some(([, values]) => values?.includes(LABEL))).toBe(false);
});

it("reads 404 for a revision that is no version, never reading its text", async () => {
  for (const [revision, history] of [
    ["3", HISTORY],
    ["1", [...HISTORY, { kind: "withdrawal", attempt: 1, submissionId: S1, revision: "1" }]],
    ["1", []],
  ] as const) {
    const { base, spy } = await fixture(textReads({ history: [...history] }));
    expect((await fetch(`${base}/${revision}`, { headers: { cookie: COOKIE } })).status).toBe(404);
    expect(spy.mock.calls.some(([sql]) => sql.includes("read_work_export"))).toBe(false);
    await reset();
  }
});

it("releases nothing withdrawn while the text was read", async () => {
  const { base } = await fixture(
    textReads({
      after: [...HISTORY, { kind: "withdrawal", attempt: 1, submissionId: S1, revision: "1" }],
    }),
  );
  const response = await fetch(`${base}/1`, { headers: { cookie: COOKIE } });
  expect(response.status).toBe(404);
  expect(await response.text()).not.toContain("prva runda");
});

it("maps the text read: 404 no relation, 401, 422 a malformed revision, 503 a bad row", async () => {
  for (const [code, status] of [
    ["ZD403", 404],
    ["ZD401", 401],
    ["XX000", 503],
  ] as const) {
    const { base } = await fixture(failing(code));
    const response = await fetch(`${base}/1`, { headers: { cookie: COOKIE } });
    expect(response.status).toBe(status);
    expect(await response.text()).not.toContain("input in it");
    await reset();
  }
  const { base, spy } = await fixture(textReads());
  for (const revision of ["0", "01", "-1", "1.5", "x", "99999999999999999"]) {
    expect((await fetch(`${base}/${revision}`, { headers: { cookie: COOKIE } })).status).toBe(422);
  }
  expect((await fetch(`${base}/1`)).status).toBe(401);
  expect(spy).not.toHaveBeenCalled();
  await reset();
  for (const text of [
    [{ outcome: "found", revision: "2", kind: "saved", body: TEXT }],
    [{ outcome: "found", revision: "1", kind: "saved", body: "{ne kanonski" }],
    [],
  ]) {
    const { base: again } = await fixture(textReads({ text }));
    expect((await fetch(`${again}/1`, { headers: { cookie: COOKIE } })).status).toBe(503);
    await reset();
  }
  const { base: refused } = await fixture(textReads({ text: [{ outcome: "not_found" }] }));
  expect((await fetch(`${refused}/1`, { headers: { cookie: COOKIE } })).status).toBe(404);
});

const progressUrl = (base: string, revision = "1") => `${base}/${revision}/reading-progress`;
const put = (url: string, body: unknown) =>
  fetch(url, { method: "PUT", headers: HEADERS, body: JSON.stringify(body) });

it("reads the caller's chapters of one version through the RPC", async () => {
  const { base, spy } = await fixture(async () => [
    { nodeId: A, readAt: AT },
    { nodeId: B, readAt: new Date("2026-12-13T07:40:12.345Z") },
  ]);
  const response = await fetch(progressUrl(base, "2"), { headers: { cookie: COOKIE } });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    chapters: [
      { nodeId: A, readAt: "2026-12-12T09:15:00.000Z" },
      { nodeId: B, readAt: "2026-12-13T07:40:12.345Z" },
    ],
  });
  expect(spy).toHaveBeenCalledWith(
    'SELECT node_id AS "nodeId", read_at AS "readAt" FROM collaboration.list_version_reading_progress($1, $2::bigint)',
    [DOCUMENT, 2],
  );
});

it("maps the reading refusals and a bad row", async () => {
  for (const [code, status] of [
    ["ZD403", 404],
    ["ZD401", 401],
    ["ZD422", 422],
    ["XX000", 503],
  ] as const) {
    const { base } = await fixture(failing(code));
    const response = await fetch(progressUrl(base), { headers: { cookie: COOKIE } });
    expect(response.status).toBe(status);
    expect(await response.text()).not.toContain("input in it");
    await reset();
  }
  for (const rows of [
    [{ nodeId: "Uvod", readAt: AT }],
    [
      { nodeId: A, readAt: AT },
      { nodeId: A, readAt: AT },
    ],
  ]) {
    const { base } = await fixture(async () => rows);
    expect((await fetch(progressUrl(base), { headers: { cookie: COOKIE } })).status).toBe(503);
    await reset();
  }
  const { base, spy } = await fixture(async () => []);
  expect((await fetch(progressUrl(base, "0"), { headers: { cookie: COOKIE } })).status).toBe(422);
  expect((await fetch(progressUrl(base))).status).toBe(401);
  expect(spy).not.toHaveBeenCalled();
});

it("replaces the chapters of one version, lowercase, and answers what is kept", async () => {
  const { base, spy } = await fixture(async () => [
    { nodeId: A, readAt: AT },
    { nodeId: B, readAt: AT },
  ]);
  const response = await put(progressUrl(base, "2"), { chapters: [A, B.toUpperCase()] });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    chapters: [
      { nodeId: A, readAt: AT.toISOString() },
      { nodeId: B, readAt: AT.toISOString() },
    ],
  });
  expect(spy).toHaveBeenCalledWith(
    'SELECT node_id AS "nodeId", read_at AS "readAt" FROM collaboration.save_version_reading_progress($1, $2::bigint, $3::uuid[])',
    [DOCUMENT, 2, [A, B]],
  );
});

it("refuses a repeated chapter, a bad body, more than 500 and a malformed revision before the database", async () => {
  const { base, spy } = await fixture(async () => []);
  const many = Array.from(
    { length: 501 },
    (_, index) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
  );
  for (const body of [
    { chapters: [A, A] },
    { chapters: [A, A.toUpperCase()] },
    { chapters: ["Uvod"] },
    { chapters: [A], revision: 1 },
    { chapters: many },
    {},
  ]) {
    expect((await put(progressUrl(base), body)).status).toBe(422);
  }
  expect((await put(progressUrl(base, "0"), { chapters: [A] })).status).toBe(422);
  expect(spy).not.toHaveBeenCalled();
});

it("saves 500 chapters, clears with an empty list and never answers other than what was sent", async () => {
  const many = Array.from(
    { length: 500 },
    (_, index) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
  );
  const { base } = await fixture(async () => many.map((nodeId) => ({ nodeId, readAt: AT })));
  const response = await put(progressUrl(base), { chapters: many });
  expect(response.status).toBe(200);
  expect(((await response.json()) as { chapters: unknown[] }).chapters).toHaveLength(500);
  await reset();
  const { base: empty } = await fixture(async () => []);
  expect(await (await put(progressUrl(empty), { chapters: [] })).json()).toEqual({ chapters: [] });
  await reset();
  const { base: more } = await fixture(async () => [
    { nodeId: A, readAt: AT },
    { nodeId: B, readAt: AT },
  ]);
  expect((await put(progressUrl(more), { chapters: [A] })).status).toBe(503);
  await reset();
  for (const [code, status] of [
    ["ZD403", 404],
    ["ZD401", 401],
    ["ZD422", 422],
    ["XX000", 503],
  ] as const) {
    const { base: refused } = await fixture(failing(code));
    expect((await put(progressUrl(refused), { chapters: [A] })).status).toBe(status);
    await reset();
  }
});

it("guards the write: no origin, wrong media type and no session never reach the database", async () => {
  const { base, spy } = await fixture(async () => []);
  const body = JSON.stringify({ chapters: [A] });
  const url = progressUrl(base);
  const noOrigin = await fetch(url, {
    method: "PUT",
    headers: { cookie: COOKIE, "content-type": "application/json" },
    body,
  });
  expect(noOrigin.status).toBe(403);
  const text = await fetch(url, {
    method: "PUT",
    headers: { ...HEADERS, "content-type": "text/plain" },
    body,
  });
  expect(text.status).toBe(415);
  const anonymous = await fetch(url, {
    method: "PUT",
    headers: { origin: ORIGIN, "content-type": "application/json" },
    body,
  });
  expect(anonymous.status).toBe(401);
  expect(spy).not.toHaveBeenCalled();
});
