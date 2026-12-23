// ANON-OCJENJIVANJE-SRV: the anonymous grading routes over a fake withActor. Every name and id is
// invented.
import { afterEach, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createAnonymousGradingRoutesFor } from "./index.ts";

const TOKEN = "T".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ORIGIN = "https://ductura.example.invalid";
const ID = "6f1d2c3a-4b5e-4f60-8a7b-9c0d1e2f3a41";
const PATH = `/teacher/assignments/${ID}/anonymous-grading`;
const STATE = {
  state: "hidden",
  changedAt: new Date("2026-12-19T10:15:00.000Z"),
  changedByName: "Vesna Vesnić",
  ungraded: 1,
};

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Answer = (sql: string, values?: readonly unknown[]) => object[] | Error;

async function serve(answer: Answer) {
  await running?.close();
  const query = vi.fn(async (sql: string, values?: readonly unknown[]) => {
    const rows = answer(sql, values);
    if (rows instanceof Error) throw rows;
    return rows;
  });
  const withActor: WithActor = (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        const rows = await query(sql, values);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createAnonymousGradingRoutesFor({ withActor }),
  });
  const base = `http://127.0.0.1:${running.port}/api/v1`;
  const headers = {
    cookie: COOKIE,
    origin: ORIGIN,
    "sec-fetch-site": "same-origin",
    "content-type": "application/json",
  };
  const get = (path = PATH) => fetch(`${base}${path}`, { headers: { cookie: COOKIE } });
  const put = (body: string, path = PATH) =>
    fetch(`${base}${path}`, { method: "PUT", headers, body });
  const reveal = (path = `${PATH}/reveal`) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { cookie: COOKIE, origin: ORIGIN, "sec-fetch-site": "same-origin" },
    });
  return { get, put, reveal, query, base };
}

const failure = (code: string) => Object.assign(new Error(code), { code });

it("reads the state for a teacher of the assignment", async () => {
  const { get, query } = await serve(() => [STATE]);
  const response = await get();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    state: "hidden",
    changedAt: "2026-12-19T10:15:00.000Z",
    changedByName: "Vesna Vesnić",
    ungradedCount: 1,
  });
  expect(query.mock.calls[0]![1]).toEqual([ID]);
});

it("reads the state with whether work has started", async () => {
  const { get, query } = await serve(() => [{ ...STATE, worksStarted: true }]);
  const response = await get(`${PATH}-v2`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    state: "hidden",
    changedAt: "2026-12-19T10:15:00.000Z",
    changedByName: "Vesna Vesnić",
    ungradedCount: 1,
    worksStarted: true,
  });
  expect(query.mock.calls[0]![1]).toEqual([ID]);
});

it("turns it on and reveals, answering whether anything was recorded", async () => {
  const { put, reveal, query } = await serve((sql) =>
    sql.includes("reveal_anonymous_grading") ? [{ changed: false }] : [{ changed: true }],
  );
  const on = await put(
    '{"enabled":true}',
    `/teacher/assignments/${ID.toUpperCase()}/anonymous-grading`,
  );
  expect(on.status).toBe(200);
  expect(await on.json()).toEqual({ changed: true });
  expect(query.mock.calls[0]![1]).toEqual([ID, true]);
  const again = await reveal();
  expect(again.status).toBe(200);
  expect(await again.json()).toEqual({ changed: false });
  const revealCall = query.mock.calls.find(([sql]) => sql.includes("reveal_anonymous_grading"));
  expect(revealCall?.[1]).toEqual([ID]);
});

it("answers refusals: 404 for no relation, 409 for a state that does not allow it", async () => {
  const stranger = await serve(() => failure("ZD403"));
  expect((await stranger.get()).status).toBe(404);
  expect((await stranger.get(`${PATH}-v2`)).status).toBe(404);
  expect((await stranger.put('{"enabled":true}')).status).toBe(404);
  expect((await stranger.reveal()).status).toBe(404);
  const conflict = await serve(() => failure("ZD409"));
  expect((await conflict.put('{"enabled":false}')).status).toBe(409);
  expect((await conflict.reveal()).status).toBe(409);
  expect((await (await serve(() => failure("ZD401"))).get()).status).toBe(401);
});

it("refuses a malformed id, a query and a malformed body without asking the database", async () => {
  const { get, put, reveal, query } = await serve(() => [STATE]);
  expect((await get("/teacher/assignments/nije-uuid/anonymous-grading")).status).toBe(404);
  expect((await get(`${PATH}?x=1`)).status).toBe(422);
  expect((await get("/teacher/assignments/nije-uuid/anonymous-grading-v2")).status).toBe(404);
  expect((await get(`${PATH}-v2?x=1`)).status).toBe(422);
  expect((await put('{"enabled":"da"}')).status).toBe(422);
  expect((await put('{"enabled":true,"x":1}')).status).toBe(422);
  expect((await put('{"enabled":')).status).toBe(400);
  expect(
    (await put('{"enabled":true}', "/teacher/assignments/nije-uuid/anonymous-grading")).status,
  ).toBe(404);
  expect((await reveal("/teacher/assignments/nije-uuid/anonymous-grading/reveal")).status).toBe(
    404,
  );
  expect(query).not.toHaveBeenCalled();
});

it("needs a session and refuses a cross-site change", async () => {
  const { base, query } = await serve(() => [STATE]);
  expect((await fetch(`${base}${PATH}`)).status).toBe(401);
  expect((await fetch(`${base}${PATH}-v2`)).status).toBe(401);
  const cross = await fetch(`${base}${PATH}`, {
    method: "PUT",
    headers: {
      cookie: COOKIE,
      origin: ORIGIN,
      "sec-fetch-site": "cross-site",
      "content-type": "application/json",
    },
    body: '{"enabled":true}',
  });
  expect(cross.status).toBe(403);
  expect(query).not.toHaveBeenCalled();
});

it("answers 503 without detail for an unexpected failure or an answer outside the shape", async () => {
  const thrown = await serve(() => new Error("secret detail"));
  const response = await thrown.get();
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("secret detail");
  expect((await (await serve(() => [{ ...STATE, ungraded: -1 }])).get()).status).toBe(503);
  expect((await (await serve(() => [{ changed: "da" }])).reveal()).status).toBe(503);
});
