import { afterEach, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createTeacherConsultationMinutesRoutesFor } from "./index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

// SRV-PREDANO-8: the HTTP adapter of the teacher's confirmation of a consultation
// record and of the confirmed minutes, over a fake transaction (so the port and the
// route are tested together). The relation itself is the functions' (pgTAP, and
// teacher-consultation-minutes.pg.integration.test.ts). Every value is invented.
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "F".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const DOCUMENT = "izmisljeni-rad-0001";
const R1 = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c11";
const R2 = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c12";
const MINUTE = new Date("2026-12-10T09:30:00.000Z");
const WRITE = { cookie: COOKIE, origin: ORIGIN };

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
    routes: createTeacherConsultationMinutesRoutesFor({ withActor: withRefs(withActor) }),
  });
  const root = `http://127.0.0.1:${running.port}/api/v1/teacher/works`;
  return {
    spy,
    confirm: (record = R1, work = DOCUMENT, headers: Record<string, string> = WRITE) =>
      fetch(`${root}/${work}/consultation-records/${record}/confirmation`, {
        method: "POST",
        headers,
      }),
    list: (headers: Record<string, string> = { cookie: COOKIE }, work = DOCUMENT) =>
      fetch(`${root}/${work}/consultation-record-confirmations`, { headers }),
    minutes: (record = R1, work = DOCUMENT, headers: Record<string, string> = { cookie: COOKIE }) =>
      fetch(`${root}/${work}/consultation-records/${record}/minutes`, { headers }),
  };
}

const failing = (code: string) => async () => {
  throw Object.assign(new Error("database said something with input in it"), { code });
};

const copy = () => ({
  heldOn: "2026-12-10",
  heldAt: "2026-12-10T09:00:00.000Z",
  revision: 3,
  topic: "Izmišljena tema",
  agreement: "Dogovor.",
  additions: [{ text: "Dopuna.", createdAt: "2026-12-10T09:20:00.000Z" }],
  tasks: [
    { text: "Zadatak", kind: "student_task", dueOn: "2026-12-20" },
    { text: "Bez vrste", kind: null, dueOn: null },
  ],
});
const minutesRow = (over: Record<string, unknown> = {}) => ({
  minutes: copy(),
  confirmedAt: MINUTE,
  answerState: null,
  answerObjection: null,
  answeredAt: null,
  ...over,
});
const confirmRow = { confirmedAt: MINUTE, additionCount: 1, taskCount: 2 };

it("confirms a record: 201 with the minute and the counts, from the session only", async () => {
  const { confirm, spy } = await fixture(async () => [confirmRow]);
  const response = await confirm();
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({
    confirmedAt: "2026-12-10T09:30:00.000Z",
    additionCount: 1,
    taskCount: 2,
  });
  expect(spy.mock.calls[0]?.[0]).toContain("collaboration.confirm_consultation_record");
  expect(spy.mock.calls[0]?.[1]).toEqual([DOCUMENT, R1]);
});

it("refuses a confirmation without a session, an origin or a record that is not a uuid", async () => {
  const { confirm, list, minutes, spy } = await fixture(async () => [confirmRow]);
  expect((await confirm(R1, DOCUMENT, { origin: ORIGIN })).status).toBe(401);
  expect((await confirm(R1, DOCUMENT, { cookie: COOKIE })).status).toBe(403);
  expect((await confirm("not-a-uuid")).status).toBe(404);
  expect((await confirm(R1.toUpperCase())).status).toBe(404);
  expect((await confirm(R1, "x%00y")).status).toBe(404);
  expect((await list({})).status).toBe(401);
  expect((await minutes(R1, DOCUMENT, {})).status).toBe(401);
  expect((await minutes("not-a-uuid")).status).toBe(404);
  expect((await list({ cookie: COOKIE }, "x%00y")).status).toBe(404);
  expect(spy).not.toHaveBeenCalled();
});

it.each([
  ["ZD401", 401, "unauthorized"],
  ["ZD403", 404, "not_found"],
  ["ZD409", 409, "conflict"],
  ["ZD422", 422, "invalid_input"],
])("answers a confirmation refused with %s as %i", async (code, status, error) => {
  const { confirm } = await fixture(failing(code));
  const response = await confirm();
  expect(response.status).toBe(status);
  expect(((await response.json()) as { code: string }).code).toBe(error);
});

it("answers 503 for an unknown database error or a row of an unexpected shape", async () => {
  const broken = await fixture(failing("XX000"));
  const response = await broken.confirm();
  expect(response.status).toBe(503);
  expect(JSON.stringify(await response.json())).not.toContain("input in it");
  await running?.close();
  running = undefined;
  const odd = await fixture(async () => [{ ...confirmRow, taskCount: -1 }]);
  expect((await odd.confirm()).status).toBe(503);
});

it("lists the confirmations, none included", async () => {
  const some = await fixture(async () => [
    { recordId: R1, ...confirmRow },
    { recordId: R2, confirmedAt: MINUTE, additionCount: 0, taskCount: 0 },
  ]);
  const response = await some.list();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    confirmations: [
      { recordId: R1, confirmedAt: "2026-12-10T09:30:00.000Z", additionCount: 1, taskCount: 2 },
      { recordId: R2, confirmedAt: "2026-12-10T09:30:00.000Z", additionCount: 0, taskCount: 0 },
    ],
  });
  await running?.close();
  running = undefined;
  const none = await fixture(async () => []);
  expect(await (await none.list()).json()).toEqual({ confirmations: [] });
});

it.each([
  ["ZD401", 401],
  ["ZD403", 404],
  ["XX000", 503],
])("answers a refused list (%s) as %i", async (code, status) => {
  const { list } = await fixture(failing(code));
  expect((await list()).status).toBe(status);
});

it("downloads the minutes as a file with the headers of a download", async () => {
  const { minutes, spy } = await fixture(async () => [minutesRow()]);
  const response = await minutes();
  expect(response.status).toBe(200);
  expect(response.headers.get("content-disposition")).toBe(
    'attachment; filename="zapisnik-konzultacija-2026-12-10.json"',
  );
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    format: "ductura.consultation-minutes.v1",
    work: DOCUMENT,
    recordId: R1,
    ...copy(),
    teacherConfirmedAt: "2026-12-10T09:30:00.000Z",
    studentAnswer: null,
  });
  expect(spy.mock.calls[0]?.[1]).toEqual([DOCUMENT, R1]);
});

it("carries the answer of the student and never an author or a name", async () => {
  const { minutes } = await fixture(async () => [
    minutesRow({
      answerState: "objected",
      answerObjection: "Rok je prekratak.",
      answeredAt: new Date("2026-12-11T08:00:00.000Z"),
    }),
  ]);
  const body = (await (await minutes()).json()) as Record<string, unknown>;
  expect(body.studentAnswer).toEqual({
    state: "objected",
    objection: "Rok je prekratak.",
    answeredAt: "2026-12-11T08:00:00.000Z",
  });
  expect(Object.keys(body).sort()).toEqual(
    [
      "format",
      "work",
      "recordId",
      "heldOn",
      "heldAt",
      "revision",
      "topic",
      "agreement",
      "additions",
      "tasks",
      "teacherConfirmedAt",
      "studentAnswer",
    ].sort(),
  );
});

it.each([
  ["ZD401", 401],
  ["ZD403", 404],
  ["XX000", 503],
])("answers refused minutes (%s) as %i", async (code, status) => {
  const { minutes } = await fixture(failing(code));
  expect((await minutes()).status).toBe(status);
});

it.each([
  ["a topic the contract does not allow", { ...copy(), topic: "" }],
  [
    "a task kind that is not one",
    { ...copy(), tasks: [{ text: "x", kind: "grade", dueOn: null }] },
  ],
  ["a key that is not part of the copy", { ...copy(), author: "izmisljeni-autor" }],
  [
    "a task longer than the contract allows",
    { ...copy(), tasks: [{ text: "x".repeat(1001), kind: null, dueOn: null }] },
  ],
])("answers 503, and never the file, when the database copy has %s", async (_name, minutes) => {
  const { minutes: read } = await fixture(async () => [minutesRow({ minutes })]);
  const response = await read();
  expect(response.status).toBe(503);
  expect(response.headers.get("content-disposition")).toBeNull();
  expect(JSON.stringify(await response.json())).not.toContain("izmisljeni-autor");
});
