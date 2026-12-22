import { randomBytes, randomUUID } from "node:crypto";

import { afterEach, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";
import { createStudioAssessmentRoutesFor } from "./index.ts";

// All people, works and texts are fictitious.
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = randomBytes(32).toString("base64url");
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const HEADERS = { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json" };
const WORK = "rad/primjer";
const ID = randomUUID();
const OPEN = { op: "open", kind: "rubric", nodeId: "p1", topic: "Jasnoća argumenta" };
const ANSWER = { op: "answer", id: ID, level: "met", note: "Teza je jasna u uvodu." };
const SECRET = "Teza se pojavljuje tek u trećem odlomku.";
const ROUND = { id: ID, kind: "rubric", nodeId: "p1", topic: "Jasnoća argumenta" };

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Query = (sql: string, values?: readonly unknown[]) => Promise<object[]>;
async function fixture(query: Query) {
  const operation = vi.fn(query);
  const withActor: WithActor = async (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        if (sql.includes("touch_current_session")) return { rows: [] as Row[], rowCount: 0 };
        const rows = await operation(sql, values);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createStudioAssessmentRoutesFor({ withActor: withRefs(withRefs(withActor)) }),
  });
  const url = `http://127.0.0.1:${running.port}/api/v1/works/${encodeURIComponent(WORK)}/studio-assessments`;
  return { url, operation };
}

const get = (url: string) => fetch(url, { headers: { cookie: COOKIE } });
const post = (url: string, body: unknown, headers: Record<string, string> = HEADERS) =>
  fetch(url, { method: "POST", headers, body: JSON.stringify(body) });

it("checks session, path, origin, content type and JSON before a database call", async () => {
  const { url, operation } = await fixture(async () => []);
  expect((await fetch(url)).status).toBe(401);
  expect(
    (await post(url, OPEN, { origin: ORIGIN, "content-type": "application/json" })).status,
  ).toBe(401);
  expect((await post(url, OPEN, { ...HEADERS, origin: "https://other.invalid" })).status).toBe(403);
  expect((await post(url, OPEN, { ...HEADERS, "content-type": "text/plain" })).status).toBe(415);
  expect((await fetch(url, { method: "POST", headers: HEADERS, body: "{" })).status).toBe(400);
  expect((await get(url.replace(encodeURIComponent(WORK), "%20rad"))).status).toBe(404);
  expect(operation).not.toHaveBeenCalled();
});

it("rejects malformed and blank commands without attempting a write", async () => {
  const { url, operation } = await fixture(async () => []);
  for (const body of [
    null,
    [],
    {},
    { ...OPEN, kind: "grade" },
    { ...OPEN, teacherId: randomUUID() },
    { ...OPEN, topic: " \n\t " },
    { ...OPEN, topic: "x".repeat(2001) },
    { ...OPEN, topic: "e\u0301" },
    { ...OPEN, nodeId: "x".repeat(257) },
    { ...ANSWER, level: "excellent" },
    { ...ANSWER, note: "\u0000" },
    { ...ANSWER, note: "\ud800" },
    { ...ANSWER, note: "a\u202Eb" },
    { ...ANSWER, id: "not-a-uuid" },
    { ...ANSWER, kind: "method" },
    { op: "withdraw", id: ID, note: "x" },
    { op: "publish", id: ID },
  ])
    expect((await post(url, body)).status).toBe(422);
  expect(operation).not.toHaveBeenCalled();
});

it("confirms each accepted command without echoing any content", async () => {
  const { url, operation } = await fixture(async () => [{ saved: true }]);
  const understanding = { op: "answer", id: ID, note: ANSWER.note };
  for (const body of [OPEN, ANSWER, understanding, { op: "withdraw", id: ID }]) {
    const response = await post(url, body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ saved: true });
    expect(operation).toHaveBeenLastCalledWith(
      expect.stringContaining("write_studio_assessment("),
      [WORK, JSON.stringify(body)],
    );
  }
});

it("passes the request key beside the command; only a new entry takes one", async () => {
  const { url, operation } = await fixture(async () => [{ saved: true }]);
  const requestKey = randomUUID();
  const command = OPEN;
  expect((await post(url, { ...command, requestKey })).status).toBe(200);
  expect(operation).toHaveBeenLastCalledWith(
    expect.stringContaining("write_studio_assessment_with_key("),
    [WORK, JSON.stringify(command), requestKey],
  );
  const calls = operation.mock.calls.length;
  for (const refused of [
    { ...command, requestKey: "nije-uuid" },
    { ...ANSWER, requestKey },
  ]) {
    expect((await post(url, refused)).status).toBe(422);
  }
  expect(operation).toHaveBeenCalledTimes(calls);
});

it("a key used for other content is a 409", async () => {
  const { url } = await fixture(async () => {
    throw Object.assign(new Error("izmišljeno"), { code: "ZD409" });
  });
  const answer = await post(url, { ...OPEN, requestKey: randomUUID() });
  expect(answer.status).toBe(409);
});

it("returns the sealed feed unchanged and never caches it", async () => {
  const feed = {
    items: [
      {
        ...ROUND,
        own: { level: "met", note: "Jasno." },
        other: { level: "partial", note: SECRET },
        otherAnswered: true,
      },
      { ...ROUND, kind: "understanding", own: null, other: null, otherAnswered: true },
      {
        ...ROUND,
        kind: "method",
        own: { level: "revisit", note: "Dopuniti." },
        other: null,
        otherAnswered: false,
      },
    ],
  };
  const { url, operation } = await fixture(async () => [{ feed: JSON.stringify(feed) }]);
  const response = await get(url);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.json()).toEqual(feed);
  expect(operation).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("list_studio_assessments("),
    [WORK],
  );
});

it("never passes on a broken seal, a wrong level or unknown fields", async () => {
  const other = { level: "partial", note: SECRET };
  const feeds = [
    // The other answer before the caller's own: the seal is broken.
    { items: [{ ...ROUND, own: null, other, otherAnswered: true }] },
    // The other answer while the database says it does not exist.
    { items: [{ ...ROUND, own: { level: "met", note: "Jasno." }, other, otherAnswered: false }] },
    // Understanding with a level, a criterion without one.
    { items: [{ ...ROUND, kind: "understanding", own: other, other: null, otherAnswered: false }] },
    {
      items: [{ ...ROUND, own: { level: null, note: SECRET }, other: null, otherAnswered: false }],
    },
    {
      items: [{ ...ROUND, own: null, other: null, otherAnswered: false, studentId: randomUUID() }],
    },
    { items: [], extra: true },
  ];
  const { url } = await fixture(async () => [{ feed: JSON.stringify(feeds.shift()) }]);
  while (feeds.length) {
    const response = await get(url);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain(SECRET);
  }
});

it("maps only the closed set of database refusals", async () => {
  const codes = ["ZD401", "ZD403", "ZD409", "ZD422", "XX000"];
  const { url } = await fixture(async () => {
    throw Object.assign(new Error("private"), { code: codes.shift() });
  });
  for (const status of [401, 404, 409, 422, 503]) {
    const response = await post(url, ANSWER);
    expect(response.status).toBe(status);
    expect(await response.text()).not.toContain("private");
  }
});
