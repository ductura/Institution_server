// The teacher's required declaration (PIL-K-IZJAVA-SRV) on a real server with
// the real pipeline, over a fake port: the success and refusal vectors of the
// contracts, a body that is not exactly {required} refused before the port,
// the port never asked for a malformed id, and 503 for an answer outside the
// contract. The framing vectors (origin, size, stream) belong to the shared
// layers and are covered by their own tests. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { SECOND_FACTOR_VECTOR } from "../contracts/index.ts";
import type { DeclarationRequiredSwitch } from "../database/index.ts";

import { createDeclarationRequiredRoutes } from "./declaration-required.ts";
import { createDatabases, createLayers, type Running, startServer } from "./index.ts";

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
  { id: "teacher.declaration-required.get", method: "GET", call: "read" },
  { id: "teacher.declaration-required.put", method: "PUT", call: "set" },
] as const;
const path = (p: Record<string, string>) =>
  `/teacher/assignments/${p.assignmentId}/declaration-required`;

let running: Running | undefined;
const calls: unknown[][] = [];
let reply: () => Promise<unknown> = async () => ({ status: "not_found" });

async function start(form = false): Promise<string> {
  const port = {
    read: (...args: unknown[]) => (calls.push(["read", ...args]), reply()),
    set: (...args: unknown[]) => (calls.push(["set", ...args]), reply()),
    requireForForm: async (...args: unknown[]) => (calls.push(["requireForForm", ...args]), true),
  } as unknown as DeclarationRequiredSwitch;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createDeclarationRequiredRoutes(port, async () => form),
  });
  return `http://127.0.0.1:${running.port}/api/v1`;
}

afterEach(async () => {
  calls.length = 0;
  reply = async () => ({ status: "not_found" });
  await running?.close();
  running = undefined;
});

const send = (base: string, method: string, v: Vector["request"]) =>
  fetch(base + path(v.params), {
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
    const got = await send(base, route.method, v.request);
    expect(got.status).toBe(v.response.status);
    const body = (await got.json()) as Record<string, unknown>;
    if (v.response.status < 300) expect(body).toEqual(v.response.body);
    else expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
  });
});

describe("the teacher's switch", () => {
  const teacher = {
    cookie: "__Host-ductus_session=izmisljeni-token-nastavnika-000000000000001",
    origin: ORIGIN,
    "sec-fetch-site": "same-origin",
    "content-type": "application/json",
  };
  const ID = "00000000-0000-4000-8000-0000000000a1";
  const put = (base: string, assignment: string, body: string) =>
    fetch(`${base}/teacher/assignments/${assignment}/declaration-required`, {
      method: "PUT",
      headers: teacher,
      body,
    });

  it("the port gets the token, the assignment and the value", async () => {
    reply = async () => ({ status: "read", required: true, changedAt: "2026-11-23T10:00:00.000Z" });
    const base = await start();
    const got = await put(base, ID, '{"required":true}');
    expect(await got.json()).toEqual({ required: true, changedAt: "2026-11-23T10:00:00.000Z" });
    expect(calls).toEqual([["set", "izmisljeni-token-nastavnika-000000000000001", ID, true]]);
  });

  it.each([
    ["a text value", '{"required":"da"}'],
    ["another field", '{"required":true,"by":"nastavnik"}'],
    ["no value", "{}"],
  ])("a body with %s is 422 and the port is not asked", async (_name, body) => {
    const base = await start();
    expect((await put(base, ID, body)).status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("a malformed id is 404 without the port", async () => {
    const base = await start();
    expect((await put(base, "nije-uuid", '{"required":true}')).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("an answer outside the contract is 503, never sent", async () => {
    reply = async () => ({ status: "read", required: "da", changedAt: null });
    const base = await start();
    const got = await fetch(`${base}/teacher/assignments/${ID}/declaration-required`, {
      headers: teacher,
    });
    expect(got.status).toBe(503);
  });

  // AI-IZJAVA-UVIJEK-SRV: an institution that publishes a declaration form.
  const TOKEN = "izmisljeni-token-nastavnika-000000000000001";
  it("with a form, GET makes the declaration required first", async () => {
    reply = async () => ({ status: "read", required: true, changedAt: null });
    const base = await start(true);
    const got = await fetch(`${base}/teacher/assignments/${ID}/declaration-required`, {
      headers: teacher,
    });
    expect(await got.json()).toEqual({ required: true, changedAt: null });
    expect(calls).toEqual([
      ["requireForForm", TOKEN, ID],
      ["read", TOKEN, ID],
    ]);
  });

  it("with a form, the teacher cannot turn it off: 422 and nothing set", async () => {
    reply = async () => ({ status: "read", required: true, changedAt: null });
    const base = await start(true);
    const got = await put(base, ID, '{"required":false}');
    expect(got.status).toBe(422);
    expect(calls).toEqual([["read", TOKEN, ID]]);
  });

  it("with a form, anyone but the teacher still reads 404 for false", async () => {
    reply = async () => ({ status: "not_found" });
    const base = await start(true);
    expect((await put(base, ID, '{"required":false}')).status).toBe(404);
    expect(calls).toEqual([["read", TOKEN, ID]]);
  });

  it("with a form, true makes it required and is set as before", async () => {
    reply = async () => ({ status: "read", required: true, changedAt: null });
    const base = await start(true);
    expect((await put(base, ID, '{"required":true}')).status).toBe(200);
    expect(calls).toEqual([
      ["requireForForm", TOKEN, ID],
      ["set", TOKEN, ID, true],
    ]);
  });

  it("without a form, false is set as before", async () => {
    reply = async () => ({ status: "read", required: false, changedAt: null });
    const base = await start();
    expect((await put(base, ID, '{"required":false}')).status).toBe(200);
    expect(calls).toEqual([["set", TOKEN, ID, false]]);
  });
});
