// The eight routes of ARH-D2 on a real server with the real pipeline (origin
// layer, JSON reader), over a fake port: the vectors of the contract, 401 before
// every other check, the 404 of a malformed id before the port, and 503 for an
// answer outside the contract. The size and stream vectors belong to the shared
// layers and are covered by their own tests. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { WorkDeletion } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createWorkDeletionRoutes } from "./index.ts";

type Vector = {
  name: string;
  code?: string;
  request: {
    params?: Record<string, string>;
    headers?: Record<string, string>;
    body?: Record<string, unknown>;
    rawBody?: string;
  };
  response: { status: number; body: Record<string, unknown> };
};
const vectorsOf = (id: string): Vector[] =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;

const ORIGIN = "https://ductura.example.invalid";
const STUDENT = "/api/v1/student";
const ADMIN = "/api/v1/institution/deletion-requests";
const WORK = "00000000-0000-4000-8000-0000000000d1";
const REQUEST = "00000000-0000-4000-8000-0000000000c1";

type Method = keyof WorkDeletion;
const READS: readonly (readonly [string, Method, string])[] = [
  ["student.trash.get", "trashed", `${STUDENT}/trash`],
  ["student.deletion-requests.get", "own", `${STUDENT}/deletion-requests`],
  ["institution.deletion-requests.get", "pending", ADMIN],
];
/** Route, port method, target id and the path for an id. */
const WRITES: readonly (readonly [string, Method, string, (id: string) => string])[] = [
  ["student.work-trash.post", "trash", WORK, (id) => `${STUDENT}/works/${id}/trash`],
  ["student.work-restore.post", "restore", WORK, (id) => `${STUDENT}/works/${id}/restore`],
  [
    "student.work-deletion-request.post",
    "request",
    WORK,
    (id) => `${STUDENT}/works/${id}/deletion-requests`,
  ],
  [
    "institution.deletion-request-approve.post",
    "approve",
    REQUEST,
    (id) => `${ADMIN}/${id}/approve`,
  ],
  ["institution.deletion-request-reject.post", "reject", REQUEST, (id) => `${ADMIN}/${id}/reject`],
];

/** Not sendable by fetch (own framing): the shared layers cover them. */
const lowLevel = (v: Vector) => v.request.headers?.["content-length"] !== undefined;
/** Refused before the port is asked. */
const BEFORE_PORT = [
  "unsupported-media-type",
  "origin-missing",
  "origin-mismatch",
  "cross-site",
  "unauthorized",
  "invalid-json",
  "unknown-field",
  "empty-reason",
];

let running: Running | undefined;
const calls: unknown[][] = [];
let answer: () => Promise<unknown>;
const reset = () => {
  answer = async () => ({ status: "not_found" });
};
reset();

async function start(): Promise<string> {
  const port =
    (name: Method) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
      return answer();
    };
  const work = {
    trash: port("trash"),
    restore: port("restore"),
    trashed: port("trashed"),
    request: port("request"),
    own: port("own"),
    pending: port("pending"),
    approve: port("approve"),
    reject: port("reject"),
  } as unknown as WorkDeletion;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createWorkDeletionRoutes({
      work,
      recordActivity: async () => undefined,
      bodyTimeoutMs: 300,
    }),
  });
  return `http://127.0.0.1:${running.port}`;
}

afterEach(async () => {
  calls.length = 0;
  reset();
  await running?.close();
  running = undefined;
});

/** What the database says for the error a vector expects. */
const REFUSALS: ReadonlyMap<string, string> = new Map([
  ["unauthorized", "unauthenticated"],
  ["forbidden", "forbidden"],
  ["not_found", "not_found"],
  ["conflict", "conflict"],
  ["not_allowed", "expired"],
]);
function portAnswers(v: Vector) {
  answer = async () => {
    if (v.response.status === 200) return { status: "ok", ...v.response.body };
    const status = REFUSALS.get(v.code ?? "");
    if (status === undefined) throw new Error("invented failure");
    return { status };
  };
}

async function expectAnswer(got: Response, v: Vector) {
  expect(got.status).toBe(v.response.status);
  const body = (await got.json()) as Record<string, unknown>;
  if (v.response.status === 200) expect(body).toEqual(v.response.body);
  else expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
}

const success = (id: string) => vectorsOf(id).find((v) => v.response.status === 200)!;
const without = (headers: Record<string, string> | undefined, name: string) =>
  Object.fromEntries(Object.entries(headers ?? {}).filter(([key]) => key.toLowerCase() !== name));

describe.each(READS)("%s", (id, method, path) => {
  it.each(vectorsOf(id).map((v) => [v.name, v] as const))("vector %s", async (name, v) => {
    portAnswers(v);
    const base = await start();
    await expectAnswer(await fetch(base + path, { headers: v.request.headers ?? {} }), v);
    if (BEFORE_PORT.includes(name)) expect(calls).toEqual([]);
    else expect(calls).toEqual([[method, expect.any(String)]]);
  });

  it("an ended session is 401 also when only the database knows it", async () => {
    answer = async () => ({ status: "unauthenticated" });
    const base = await start();
    const got = await fetch(base + path, { headers: success(id).request.headers! });
    expect(got.status).toBe(401);
  });

  it("without a session is 401 before the cross-site check, with one 403", async () => {
    const base = await start();
    const headers = { ...success(id).request.headers!, "sec-fetch-site": "cross-site" };
    expect((await fetch(base + path, { headers: without(headers, "cookie") })).status).toBe(401);
    expect((await fetch(base + path, { headers })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("an answer outside the contract is 503", async () => {
    answer = async () => ({ status: "ok", requests: [{ requestId: "x" }], drafts: [{}] });
    const base = await start();
    const got = await fetch(base + path, { headers: success(id).request.headers! });
    expect(got.status).toBe(503);
  });
});

describe.each(WRITES)("%s", (id, method, target, pathOf) => {
  const post = (base: string, to: string, v: Vector, headers = v.request.headers ?? {}) =>
    fetch(base + pathOf(to), {
      method: "POST",
      headers,
      body: v.request.rawBody ?? JSON.stringify(v.request.body),
    });

  it.each(
    vectorsOf(id)
      .filter((v) => !lowLevel(v))
      .map((v) => [v.name, v] as const),
  )("vector %s", async (name, v) => {
    portAnswers(v);
    const base = await start();
    await expectAnswer(await post(base, target, v), v);
    if (BEFORE_PORT.includes(name)) return expect(calls).toEqual([]);
    const reason = method === "request" ? [v.request.body!.reason] : [];
    expect(calls).toEqual([[method, expect.any(String), target, ...reason]]);
  });

  it("without a session is 401 before the id and the body are read", async () => {
    const base = await start();
    const v = success(id);
    const bad = { ...v, request: { ...v.request, rawBody: "{" } };
    const got = await post(base, "%E0%A4%A", bad, without(v.request.headers, "cookie"));
    expect(got.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("a malformed id is the 404 of a missing one, before the port", async () => {
    const base = await start();
    const missing = await post(base, target, success(id));
    expect(calls).toHaveLength(1);
    const malformed = await post(base, "%E0%A4%A", success(id));
    expect(calls).toHaveLength(1);
    const strip = async (got: Response) => ({
      status: got.status,
      body: { ...((await got.json()) as object), requestId: null },
    });
    expect(await strip(malformed)).toEqual(await strip(missing));
  });

  it("an answer outside the contract is 503", async () => {
    answer = async () => ({ status: "ok", outcome: "erased" });
    const base = await start();
    expect((await post(base, target, success(id))).status).toBe(503);
  });
});

it("asks for a request by its id in lower case", async () => {
  answer = async () => ({ status: "ok", outcome: "approved" });
  const base = await start();
  const v = success("institution.deletion-request-approve.post");
  const got = await fetch(`${base}${ADMIN}/${REQUEST.toUpperCase()}/approve`, {
    method: "POST",
    headers: v.request.headers ?? {},
    body: "{}",
  });
  expect(got.status).toBe(200);
  expect(calls).toEqual([["approve", expect.any(String), REQUEST]]);
});
