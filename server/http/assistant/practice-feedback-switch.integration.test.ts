// The teacher's practice feedback switch (FUN-ASISTENT-POVRATNA-SRV2) on a real
// server with the real pipeline, over a fake port: a teacher reads and sets the
// switch, a body that is not exactly {enabled} and a malformed id never reach
// the port, the database's refusals read as 404 and 422, a broken port is 503,
// and the production mount carries both routes. All values are invented.
import { afterEach, describe, expect, it } from "vitest";

import type { PracticeFeedbackSwitchPort } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createPracticeFeedbackRoutesFor, createPracticeFeedbackSwitchRoutes } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const ASSIGNMENT = "00000000-0000-4000-8000-0000000003e1";
const TOKEN = "izmisljeni-token-nastavnika-000000000000001";
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const PATH = `/teacher/assignments/${ASSIGNMENT}/practice-feedback`;

let running: Running | undefined;
const calls: unknown[][] = [];
let reply: () => Promise<unknown> = async () => ({ status: "not_found" });

async function start(): Promise<string> {
  const port = {
    read: (...args: unknown[]) => (calls.push(["read", ...args]), reply()),
    set: (...args: unknown[]) => (calls.push(["set", ...args]), reply()),
  } as unknown as PracticeFeedbackSwitchPort;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createPracticeFeedbackSwitchRoutes(port),
  });
  return `http://127.0.0.1:${running.port}/api/v1`;
}

afterEach(async () => {
  calls.length = 0;
  reply = async () => ({ status: "not_found" });
  await running?.close();
  running = undefined;
});

const get = (base: string, path: string, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, {
    headers: { "sec-fetch-site": "same-origin", cookie: COOKIE, ...headers },
  });
const put = (base: string, path: string, body: string, cookie: string | null = COOKIE) =>
  fetch(`${base}${path}`, {
    method: "PUT",
    headers: {
      ...(cookie === null ? {} : { cookie }),
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body,
  });

describe("teacher.practice-feedback", () => {
  it("reads the switch of the assignment", async () => {
    const base = await start();
    reply = async () => ({ status: "read", enabled: false });
    const response = await get(base, PATH);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ enabled: false });
    expect(calls).toEqual([["read", TOKEN, ASSIGNMENT]]);
  });

  it("sets the switch, sending exactly the state, the id in lower case", async () => {
    const base = await start();
    reply = async () => ({ status: "read", enabled: true });
    const upper = `/teacher/assignments/${ASSIGNMENT.toUpperCase()}/practice-feedback`;
    const response = await put(base, upper, '{"enabled":true}');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ enabled: true });
    expect(calls).toEqual([["set", TOKEN, ASSIGNMENT, true]]);
  });

  it.each([
    ['{"enabled":"true"}', 422],
    ['{"enabled":null}', 422],
    ['{"enabled":true,"assignmentId":"x"}', 422],
    ["{}", 422],
    ["[]", 422],
    ['{"enabled":', 400],
  ])("a body %s is %i and reaches no port", async (body, status) => {
    const base = await start();
    expect((await put(base, PATH, body)).status).toBe(status);
    expect(calls).toEqual([]);
  });

  it("a malformed assignment is 404 and reaches no port", async () => {
    const base = await start();
    const path = "/teacher/assignments/nije-uuid/practice-feedback";
    expect((await get(base, path)).status).toBe(404);
    expect((await put(base, path, '{"enabled":true}')).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("another's assignment is 404, a lost session 401, not a practice one 422", async () => {
    const base = await start();
    for (const [status, code] of [
      ["not_found", 404],
      ["unauthorized", 401],
      ["invalid_input", 422],
    ] as const) {
      reply = async () => ({ status });
      const read = await get(base, PATH);
      expect(read.status).toBe(code);
      expect(read.headers.get("cache-control")).toBe("no-store");
      expect((await put(base, PATH, '{"enabled":true}')).status).toBe(code);
    }
  });

  it("no session is 401 and reaches no port", async () => {
    const base = await start();
    expect((await get(base, PATH, { cookie: "" })).status).toBe(401);
    expect((await put(base, PATH, '{"enabled":true}', null)).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("a cross-site read is 403 and reaches no port", async () => {
    const base = await start();
    expect((await get(base, PATH, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("a thrown port and an answer outside the contract are 503", async () => {
    const base = await start();
    reply = async () => {
      throw new Error("izmišljena greška baze");
    };
    expect((await get(base, PATH)).status).toBe(503);
    expect((await put(base, PATH, '{"enabled":false}')).status).toBe(503);
    reply = async () => ({ status: "read", enabled: "true" });
    expect((await get(base, PATH)).status).toBe(503);
  });

  it("the production mount carries the student route and both teacher routes", () => {
    const ids = createPracticeFeedbackRoutesFor({
      withActor: async () => {
        throw new Error("never called");
      },
    }).map((route) => route.contract.id);
    expect(ids).toEqual([
      "student.practice-feedback.post",
      "teacher.practice-feedback.get",
      "teacher.practice-feedback.put",
    ]);
  });
});
