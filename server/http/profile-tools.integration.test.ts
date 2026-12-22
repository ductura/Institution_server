// The profile tools of an assignment (SRV-ED-PROFIL-ALATI) on a real server with the real pipeline,
// over a fake port: the success and refusal vectors of the three contracts, a body that is not
// exactly {tools} refused before the port, the port never asked for a malformed id, and 503 for an
// answer outside the contract. The framing vectors (origin, size, stream) belong to the shared
// layers and are covered by their own tests. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { SECOND_FACTOR_VECTOR } from "../contracts/index.ts";
import type { ProfileToolsPort } from "../database/index.ts";

import { createDatabases, createLayers, type Running, startServer } from "./index.ts";
import { createProfileToolsRoutes } from "./profile-tools.ts";

type Vector = {
  name: string;
  request: {
    params: Record<string, string>;
    headers?: Record<string, string>;
    body?: unknown;
    rawBody?: string;
  };
  response: { status: number; body: Record<string, unknown> };
};
const vectorsOf = (id: string): Vector[] =>
  (
    JSON.parse(
      readFileSync(new URL(`../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors.filter((v) => v.name !== SECOND_FACTOR_VECTOR);
const ORIGIN = "https://ductura.example.invalid";
const FRAMING = new Set([
  "origin-missing",
  "origin-mismatch",
  "cross-site",
  "body-too-large",
  "body-timeout",
  "content-length-invalid",
  "content-length-mismatch",
  "body-stream-error",
]);
const ROUTES = [
  { id: "teacher.assignment-profile-tools.get", method: "GET", who: "teacher" },
  { id: "teacher.assignment-profile-tools.put", method: "PUT", who: "teacher" },
  { id: "student.assignment-profile-tools.get", method: "GET", who: "student" },
] as const;
const path = (who: string, p: Record<string, string>) =>
  `/${who}/assignments/${p.assignmentId}/profile-tools`;

let running: Running | undefined;
const calls: unknown[][] = [];
let reply: () => Promise<unknown> = async () => ({ status: "not_found" });

async function start(): Promise<string> {
  const port = {
    read: (...args: unknown[]) => (calls.push(["read", ...args]), reply()),
    set: (...args: unknown[]) => (calls.push(["set", ...args]), reply()),
    readAsStudent: (...args: unknown[]) => (calls.push(["readAsStudent", ...args]), reply()),
  } as unknown as ProfileToolsPort;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createProfileToolsRoutes(port),
  });
  return `http://127.0.0.1:${running.port}/api/v1`;
}

afterEach(async () => {
  calls.length = 0;
  reply = async () => ({ status: "not_found" });
  await running?.close();
  running = undefined;
});

const send = (base: string, who: string, method: string, v: Vector["request"]) =>
  fetch(base + path(who, v.params), {
    method,
    headers: v.headers ?? {},
    ...(v.rawBody !== undefined || v.body !== undefined
      ? { body: v.rawBody ?? JSON.stringify(v.body) }
      : {}),
  });

function portAnswer(v: Vector): unknown {
  const { status, body } = v.response;
  if (status === 200) return { status: "read", ...body };
  if (status === 401) return { status: "unauthorized" };
  if (status === 404) return { status: "not_found" };
  if (status === 422) return { status: "invalid_input" };
  throw new Error("izmišljen kvar baze");
}

describe.each(ROUTES.map((r) => [r.id, r] as const))("%s", (id, route) => {
  const vectors = vectorsOf(id).filter((v) => !FRAMING.has(v.name));
  it.each(vectors.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    reply = async () => portAnswer(v);
    const base = await start();
    const got = await send(base, route.who, route.method, v.request);
    expect(got.status).toBe(v.response.status);
    const body = (await got.json()) as Record<string, unknown>;
    if (v.response.status < 300) expect(body).toEqual(v.response.body);
    else expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
  });
});

describe("the profile tools", () => {
  const teacher = {
    cookie: "__Host-ductus_session=izmisljeni-token-nastavnika-000000000000001",
    origin: ORIGIN,
    "sec-fetch-site": "same-origin",
    "content-type": "application/json",
  };
  const ID = "00000000-0000-4000-8000-0000000000a1";
  const put = (base: string, assignment: string, body: string) =>
    fetch(`${base}/teacher/assignments/${assignment}/profile-tools`, {
      method: "PUT",
      headers: teacher,
      body,
    });

  it("the port gets the token, the assignment and the tools", async () => {
    reply = async () => ({
      status: "read",
      tools: ["formula", "chem"],
      changedAt: "2026-12-03T10:00:00.000Z",
    });
    const base = await start();
    const got = await put(base, ID, '{"tools":["chem","formula"]}');
    expect(await got.json()).toEqual({
      tools: ["formula", "chem"],
      changedAt: "2026-12-03T10:00:00.000Z",
    });
    expect(calls).toEqual([
      ["set", "izmisljeni-token-nastavnika-000000000000001", ID, ["chem", "formula"]],
    ]);
  });

  it("the student route asks the student read, never the teacher's", async () => {
    reply = async () => ({ status: "read", tools: ["code"] });
    const base = await start();
    const got = await fetch(`${base}/student/assignments/${ID}/profile-tools`, {
      headers: { cookie: teacher.cookie },
    });
    expect(await got.json()).toEqual({ tools: ["code"] });
    expect(calls.map(([call]) => call)).toEqual(["readAsStudent"]);
  });

  it.each([
    ["an unknown tool", '{"tools":["latex"]}'],
    ["four tools", '{"tools":["formula","code","chem","code"]}'],
    ["a text instead of a list", '{"tools":"formula"}'],
    ["another field", '{"tools":[],"by":"nastavnik"}'],
    ["no value", "{}"],
  ])("a body with %s is 422 and the port is not asked", async (_name, body) => {
    const base = await start();
    expect((await put(base, ID, body)).status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("a repeated tool the port refuses is 422", async () => {
    reply = async () => ({ status: "invalid_input" });
    const base = await start();
    expect((await put(base, ID, '{"tools":["code","code"]}')).status).toBe(422);
  });

  it("a malformed id is 404 without the port", async () => {
    const base = await start();
    expect((await put(base, "nije-uuid", '{"tools":[]}')).status).toBe(404);
    const student = await fetch(`${base}/student/assignments/nije-uuid/profile-tools`, {
      headers: { cookie: teacher.cookie },
    });
    expect(student.status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("a cross-site read is 403 without the port", async () => {
    const base = await start();
    const got = await fetch(`${base}/student/assignments/${ID}/profile-tools`, {
      headers: { cookie: teacher.cookie, "sec-fetch-site": "cross-site" },
    });
    expect(got.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it.each([
    ["an unknown tool", { status: "read", tools: ["latex"], changedAt: null }],
    ["a missing instant", { status: "read", tools: [] }],
  ])("an answer with %s is 503, never sent", async (_name, answer) => {
    reply = async () => answer;
    const base = await start();
    const got = await fetch(`${base}/teacher/assignments/${ID}/profile-tools`, {
      headers: teacher,
    });
    expect(got.status).toBe(503);
  });
});
