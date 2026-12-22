import { afterEach, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createTeacherReadingProgressRoutesFor } from "./index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

// SRV-PREDANO-3: the HTTP adapter of the mentor's reading progress over a fake
// transaction. The relation itself is the RPC's (db/main/tests/356-*.sql).
const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "E".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const DOCUMENT = "izmisljeni-rad-0001";
const HEADERS = { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json" };
const A = "3f6b2c1e-8a4d-4e2f-9b7c-0d1e2f3a4b5c";
const B = "7c9d0e1f-2a3b-4c5d-8e6f-1a2b3c4d5e6f";
const AT = new Date("2026-12-12T09:15:00.000Z");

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
    routes: createTeacherReadingProgressRoutesFor({ withActor: withRefs(withActor) }),
  });
  const url = `http://127.0.0.1:${running.port}/api/v1/teacher/works/${DOCUMENT}/reading-progress`;
  return { url, spy };
}

const failing = (code: string) => async () => {
  throw Object.assign(new Error("database said something with input in it"), { code });
};
const put = (url: string, body: unknown) =>
  fetch(url, { method: "PUT", headers: HEADERS, body: JSON.stringify(body) });

it("reads the caller's chapters through the RPC, as the contract", async () => {
  const { url, spy } = await fixture(async () => [
    { nodeId: A, readAt: AT },
    { nodeId: B, readAt: new Date("2026-12-13T07:40:12.345Z") },
  ]);
  const response = await fetch(url, { headers: { cookie: COOKIE } });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    chapters: [
      { nodeId: A, readAt: "2026-12-12T09:15:00.000Z" },
      { nodeId: B, readAt: "2026-12-13T07:40:12.345Z" },
    ],
  });
  expect(spy).toHaveBeenCalledWith(
    'SELECT node_id AS "nodeId", read_at AS "readAt" FROM collaboration.list_reading_progress($1)',
    [DOCUMENT],
  );
});

it("answers an empty list while nothing is marked", async () => {
  const { url } = await fixture(async () => []);
  const response = await fetch(url, { headers: { cookie: COOKIE } });
  expect(await response.json()).toEqual({ chapters: [] });
});

it("reads 404 for no relation and an unknown work, 401 without a session, 503 otherwise", async () => {
  for (const [code, status] of [
    ["ZD403", 404],
    ["ZD401", 401],
    ["XX000", 503],
  ] as const) {
    const { url } = await fixture(failing(code));
    const response = await fetch(url, { headers: { cookie: COOKIE } });
    expect(response.status).toBe(status);
    expect(await response.text()).not.toContain("input in it");
    await running?.close();
    running = undefined;
  }
  const { url, spy } = await fixture(async () => []);
  expect((await fetch(url)).status).toBe(401);
  expect(spy).not.toHaveBeenCalled();
});

it("reads 503 for a row of the wrong shape or a chapter twice", async () => {
  for (const rows of [
    [{ nodeId: "Uvod", readAt: AT }],
    [{ nodeId: A, readAt: "2026-12-12" }],
    [
      { nodeId: A, readAt: AT },
      { nodeId: A, readAt: AT },
    ],
  ]) {
    const { url } = await fixture(async () => rows);
    expect((await fetch(url, { headers: { cookie: COOKIE } })).status).toBe(503);
    await running?.close();
    running = undefined;
  }
});

it("replaces the chapters, lowercase, and answers what is kept", async () => {
  const { url, spy } = await fixture(async () => [
    { nodeId: A, readAt: AT },
    { nodeId: B, readAt: AT },
  ]);
  const response = await put(url, { chapters: [A, B.toUpperCase()] });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    chapters: [
      { nodeId: A, readAt: AT.toISOString() },
      { nodeId: B, readAt: AT.toISOString() },
    ],
  });
  expect(spy).toHaveBeenCalledWith(
    'SELECT node_id AS "nodeId", read_at AS "readAt" FROM collaboration.save_reading_progress($1, $2::uuid[])',
    [DOCUMENT, [A, B]],
  );
});

it("refuses a repeated chapter, in any case, before the database", async () => {
  const { url, spy } = await fixture(async () => []);
  for (const chapters of [
    [A, A],
    [A, A.toUpperCase()],
  ]) {
    const response = await put(url, { chapters });
    expect(response.status).toBe(422);
  }
  expect(spy).not.toHaveBeenCalled();
});

it("refuses a chapter that is not a node, an extra field and more than 500", async () => {
  const { url, spy } = await fixture(async () => []);
  const many = Array.from(
    { length: 501 },
    (_, index) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
  );
  for (const body of [
    { chapters: ["Uvod"] },
    { chapters: [A], readAt: AT.toISOString() },
    { chapters: many },
    {},
    { chapters: null },
  ]) {
    expect((await put(url, body)).status).toBe(422);
  }
  expect(spy).not.toHaveBeenCalled();
});

it("saves 500 chapters, the most the contract allows", async () => {
  const many = Array.from(
    { length: 500 },
    (_, index) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
  );
  const { url } = await fixture(async () => many.map((nodeId) => ({ nodeId, readAt: AT })));
  const response = await put(url, { chapters: many });
  expect(response.status).toBe(200);
  expect(((await response.json()) as { chapters: unknown[] }).chapters).toHaveLength(500);
});

it("clears with an empty list", async () => {
  const { url, spy } = await fixture(async () => []);
  const response = await put(url, { chapters: [] });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ chapters: [] });
  expect(spy.mock.calls[0]?.[1]).toEqual([DOCUMENT, []]);
});

it("maps the RPC's refusals and never answers other than what was sent", async () => {
  for (const [code, status] of [
    ["ZD403", 404],
    ["ZD401", 401],
    ["ZD422", 422],
    ["XX000", 503],
  ] as const) {
    const { url } = await fixture(failing(code));
    expect((await put(url, { chapters: [A] })).status).toBe(status);
    await running?.close();
    running = undefined;
  }
  // The database keeps a chapter that was not sent: unavailable, never answered.
  const { url } = await fixture(async () => [
    { nodeId: A, readAt: AT },
    { nodeId: B, readAt: AT },
  ]);
  expect((await put(url, { chapters: [A] })).status).toBe(503);
});

it("guards the write: no origin, wrong media type and no session never reach the database", async () => {
  const { url, spy } = await fixture(async () => []);
  const body = JSON.stringify({ chapters: [A] });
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
