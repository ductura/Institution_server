// The place of the last edit (ED-POB-10.a) on a real server with the real
// pipeline, over a fake port: the vectors of the contract, malformed input
// refused before the port, and 503 for an answer outside the contract. The
// framing vectors (origin, size, stream) belong to the shared layers and are
// covered by their own tests. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { EditingPlaces } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createEditingPlaceRoutes } from "./index.ts";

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
const vectorsOf = (route: string) =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${route}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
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
const TOKEN = "izmisljeni-token-rada-000000000000000000001";
const STUDENT = {
  cookie: `__Host-ductus_session=${TOKEN}`,
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
};
const PATH = "/works/izmisljeni-rad-0001/editing-place";

let running: Running | undefined;
const calls: unknown[][] = [];
let reply: unknown = { status: "not_found" };

async function send(path: string, init: { method?: string; headers?: object; body?: string } = {}) {
  const port = {
    read: async (...args: unknown[]) => (calls.push(["read", ...args]), reply),
    keep: async (...args: unknown[]) => (calls.push(["keep", ...args]), reply),
  } as unknown as EditingPlaces;
  running ??= await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createEditingPlaceRoutes(port),
  });
  return fetch(`http://127.0.0.1:${running.port}/api/v1${path}`, init as RequestInit);
}
const COOKIE = { headers: { cookie: STUDENT.cookie } };
const put = (body: unknown, path = PATH) =>
  send(path, { method: "PUT", headers: STUDENT, body: JSON.stringify(body) });

afterEach(async () => {
  calls.length = 0;
  reply = { status: "not_found" };
  await running?.close();
  running = undefined;
});

const STATUS: Record<number, string> = {
  200: "ok",
  401: "unauthenticated",
  404: "not_found",
  422: "invalid",
};

async function answersAs(v: Vector, path: string, method: string) {
  reply = {
    ...(v.response.status === 200 ? v.response.body : {}),
    status: STATUS[v.response.status] ?? "unavailable",
  };
  const got = await send(path, {
    method,
    headers: v.request.headers ?? {},
    ...(v.request.rawBody !== undefined || v.request.body !== undefined
      ? { body: v.request.rawBody ?? JSON.stringify(v.request.body) }
      : {}),
  });
  expect(got.status).toBe(v.response.status);
  const body = (await got.json()) as Record<string, unknown>;
  if (v.response.status < 300) expect(body).toEqual(v.response.body);
  else expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
}

describe("work.editing-place.get", () => {
  it.each(vectorsOf("work.editing-place.get").map((v) => [v.name, v] as const))(
    "vector %s",
    async (_name, v) => {
      await answersAs(v, `/works/${v.request.params.documentId}/editing-place`, "GET");
    },
  );

  it("asks the port once with the session and the work; a malformed work is 404", async () => {
    reply = { status: "ok", place: null, savedAt: null };
    expect((await send(PATH, COOKIE)).status).toBe(200);
    expect((await send("/works/%20rad/editing-place", COOKIE)).status).toBe(404);
    expect(calls).toEqual([["read", TOKEN, "izmisljeni-rad-0001"]]);
  });

  it("an answer outside the contract is 503, never sent", async () => {
    reply = { status: "ok", place: { block: "dva odlomka", offset: 1 }, savedAt: null };
    const got = await send(PATH, COOKIE);
    expect(got.status).toBe(503);
    expect(await got.text()).not.toMatch(/odlomka/);
  });
});

describe("work.editing-place.put", () => {
  it.each(
    vectorsOf("work.editing-place.put")
      .filter((v) => !FRAMING.has(v.name))
      .map((v) => [v.name, v] as const),
  )("vector %s", async (_name, v) => {
    await answersAs(v, `/works/${v.request.params.documentId}/editing-place`, "PUT");
  });

  it("asks the port once with the session, the work and the place", async () => {
    const place = { block: "a".repeat(64), offset: 1_000_000 };
    reply = { status: "ok", place, savedAt: "2027-01-02T09:30:00.000Z" };
    expect((await put({ place })).status).toBe(200);
    reply = { status: "ok", place: null, savedAt: null };
    expect((await put({ place: null })).status).toBe(200);
    expect(calls).toEqual([
      ["keep", TOKEN, "izmisljeni-rad-0001", place],
      ["keep", TOKEN, "izmisljeni-rad-0001", null],
    ]);
  });

  it.each([
    ["no place", {}],
    ["no offset", { place: { block: "a" } }],
    ["an empty block", { place: { block: "", offset: 0 } }],
    ["a long block", { place: { block: "a".repeat(65), offset: 0 } }],
    ["a line end in the block", { place: { block: "a\n", offset: 0 } }],
    ["a negative offset", { place: { block: "a", offset: -1 } }],
    ["half an offset", { place: { block: "a", offset: 1.5 } }],
    ["an offset past the limit", { place: { block: "a", offset: 1_000_001 } }],
    ["text of the work", { place: { block: "a", offset: 0, text: "Uvod" } }],
    ["another person", { place: null, ownerId: "izmisljeni-student-2" }],
  ])("a body with %s is 422 and the port is not asked", async (_name, body) => {
    expect((await put(body)).status).toBe(422);
    expect(calls).toEqual([]);
  });
});
