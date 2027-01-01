// ED-NOV-16-SRV: the types of sources an assignment allows on a real server with the real
// pipeline, over a fake port: the vectors of the three contracts, another's
// assignment read as 404 and 503 for an answer outside the contract. The framing
// vectors belong to the shared layers and are covered by their own tests. All
// values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ASSIGNMENT_SOURCE_TYPES,
  DOCUMENT_FORMAT_V5,
  SECOND_FACTOR_VECTOR,
} from "../../contracts/index.ts";
import type { SourceRulePort } from "../../database/index.ts";

import {
  createDatabases,
  createLayers,
  type Running,
  startServer,
  type TeachingRecord,
} from "../index.ts";
import { createSourceRuleRoutes } from "./index.ts";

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
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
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
  { id: "teacher.assignment-source-rule.put", method: "PUT", scope: "teacher" },
  { id: "student.assignment-source-rule.get", method: "GET", scope: "student" },
  { id: "teacher.assignment-source-rule.get", method: "GET", scope: "teacher" },
] as const;
const path = (scope: string, assignmentId: string) =>
  `/${scope}/assignments/${assignmentId}/source-rule`;

let running: Running | undefined;
const recordTeaching = vi.fn<TeachingRecord>();
const recorded = () => recordTeaching.mock.calls.map((call) => call.slice(2));
const calls: unknown[][] = [];
let reply: () => Promise<unknown> = async () => ({ status: "not_found" });

async function start(): Promise<string> {
  const port = {
    read: (...args: unknown[]) => (calls.push(["read", ...args]), reply()),
    readAsTeacher: (...args: unknown[]) => (calls.push(["readAsTeacher", ...args]), reply()),
    set: (...args: unknown[]) => (calls.push(["set", ...args]), reply()),
  } as unknown as SourceRulePort;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createSourceRuleRoutes(port, recordTeaching),
  });
  return `http://127.0.0.1:${running.port}/api/v1`;
}

afterEach(async () => {
  recordTeaching.mockClear();
  calls.length = 0;
  reply = async () => ({ status: "not_found" });
  await running?.close();
  running = undefined;
});

function portAnswer(v: Vector): unknown {
  const { status, body } = v.response;
  if (status === 200) return { status: "read", rule: body };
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
    const got = await fetch(base + path(route.scope, v.request.params.assignmentId!), {
      method: route.method,
      headers: v.request.headers ?? {},
      ...(v.request.rawBody !== undefined || v.request.body !== undefined
        ? { body: v.request.rawBody ?? JSON.stringify(v.request.body) }
        : {}),
    });
    expect(got.status).toBe(v.response.status);
    const body = (await got.json()) as Record<string, unknown>;
    if (v.response.status < 300) expect(body).toEqual(v.response.body);
    else expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
    // KONZ-NASTAVA-SRV: only an accepted PUT is recorded; reads and refusals are not.
    const accepted = route.method === "PUT" && v.response.status === 200;
    expect(recorded()).toEqual(
      accepted
        ? [["assignment_changed", "assignment", v.request.params.assignmentId!.toLowerCase()]]
        : [],
    );
    if (accepted) expect(recordTeaching.mock.calls[0]?.[0]).toEqual(expect.any(String));
  });
});

const ID = "00000000-0000-4000-8000-0000000000a1";
const TEACHER = {
  cookie: "__Host-ductus_session=izmisljeni-token-nastavnika-000000000000001",
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
};
const STUDENT = { cookie: "__Host-ductus_session=izmisljeni-token-predaje-000000000000000000" };
const put = (base: string, assignment: string, body: string) =>
  fetch(base + path("teacher", assignment), { method: "PUT", headers: TEACHER, body });

const RULE = {
  allowedTypes: ["book", "web"],
  note: "Izmišljena napomena.",
  setAt: "2026-10-01T08:00:00.000Z",
};
const BODY = { allowedTypes: ["book", "web"], note: "Izmišljena napomena." };

describe("the teacher sets it", () => {
  it("the port gets the token, the id in lowercase and the rule", async () => {
    reply = async () => ({ status: "read", rule: RULE });
    const base = await start();
    const got = await put(base, ID.toUpperCase(), JSON.stringify(BODY));
    expect(await got.json()).toEqual(RULE);
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(calls).toEqual([["set", "izmisljeni-token-nastavnika-000000000000001", ID, BODY]]);
    expect(recorded()).toEqual([["assignment_changed", "assignment", ID]]);
  });

  it("a text the port refuses is 422 and not recorded", async () => {
    reply = async () => ({ status: "invalid_input" });
    const base = await start();
    expect((await put(base, ID, JSON.stringify({ ...BODY, note: " " }))).status).toBe(422);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("every type of the format and the longest note, 500 characters, fit the body", async () => {
    const full = { allowedTypes: [...ASSIGNMENT_SOURCE_TYPES], note: "š".repeat(500) };
    reply = async () => ({ status: "read", rule: { ...RULE, ...full } });
    const base = await start();
    expect((await put(base, ID, JSON.stringify(full))).status).toBe(200);
  });

  it("the types are those of the published format, sent in its order", async () => {
    expect(ASSIGNMENT_SOURCE_TYPES).toEqual(Object.keys(DOCUMENT_FORMAT_V5.sourceTypeFields));
    reply = async () => ({ status: "read", rule: RULE });
    const base = await start();
    await put(base, ID, JSON.stringify({ ...BODY, allowedTypes: ["web", "book"] }));
    expect(calls).toEqual([["set", "izmisljeni-token-nastavnika-000000000000001", ID, BODY]]);
  });

  it("no type and no note is a rule too: every type is allowed", async () => {
    const none = { allowedTypes: [], note: null };
    reply = async () => ({ status: "read", rule: { ...none, setAt: null } });
    const base = await start();
    expect((await put(base, ID, JSON.stringify(none))).status).toBe(200);
  });

  it.each([
    ["a type outside a list", { ...BODY, allowedTypes: "book" }],
    ["a type the format does not have", { ...BODY, allowedTypes: ["book", "nepoznato"] }],
    ["the same type twice", { ...BODY, allowedTypes: ["book", "book"] }],
    ["no note", { allowedTypes: [] }],
    ["no types", { note: null }],
    ["a field that would refuse a submission", { ...BODY, required: true }],
    ["an empty note", { ...BODY, note: "" }],
    ["a note over 500 characters", { ...BODY, note: "a".repeat(501) }],
  ])("a body with %s is 422 and the port is not asked", async (_name, body) => {
    const base = await start();
    expect((await put(base, ID, JSON.stringify(body))).status).toBe(422);
    expect(calls).toEqual([]);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("a malformed id and another's assignment are 404; only the second asks the port", async () => {
    const base = await start();
    expect((await put(base, "nije-uuid", JSON.stringify(BODY))).status).toBe(404);
    expect(calls).toEqual([]);
    expect((await put(base, ID, JSON.stringify(BODY))).status).toBe(404);
    expect(calls).toHaveLength(1);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("an answer outside the contract is 503, never sent or recorded", async () => {
    reply = async () => ({ status: "read", rule: { ...RULE, points: -2 } });
    const base = await start();
    expect((await put(base, ID, JSON.stringify(BODY))).status).toBe(503);
    expect(recordTeaching).not.toHaveBeenCalled();
  });
});

describe.each([
  ["student", "read", STUDENT, "izmisljeni-token-predaje-000000000000000000"],
  [
    "teacher",
    "readAsTeacher",
    { cookie: TEACHER.cookie },
    "izmisljeni-token-nastavnika-000000000000001",
  ],
] as const)("the %s reads it", (scope, method, headers, token) => {
  const get = (base: string, assignment: string, more: Record<string, string> = {}) =>
    fetch(base + path(scope, assignment), { headers: { ...headers, ...more } });

  it("only the own method of the port is asked, with the token and the id in lowercase", async () => {
    reply = async () => ({ status: "read", rule: RULE });
    const base = await start();
    const got = await get(base, ID.toUpperCase());
    expect(await got.json()).toEqual(RULE);
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(calls).toEqual([[method, token, ID]]);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("a malformed id is 404 and a cross-site read 403, both without the port", async () => {
    const base = await start();
    expect((await get(base, "nije-uuid")).status).toBe(404);
    expect((await get(base, ID, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("an answer outside the contract or a failing port is 503", async () => {
    reply = async () => ({ status: "read", rule: { ...RULE, setAt: "jučer" } });
    const base = await start();
    expect((await get(base, ID)).status).toBe(503);
    reply = async () => {
      throw new Error("izmišljen kvar baze");
    };
    expect((await get(base, ID)).status).toBe(503);
  });
});
