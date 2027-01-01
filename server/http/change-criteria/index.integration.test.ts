// The links between changes and criteria (OC-60) on a real server with the real
// pipeline, over a fake port: the vectors of the contract, malformed input
// refused before the port, and 503 for an answer outside the contract. The
// framing vectors (origin, size, stream, second factor) belong to the shared layers and are
// covered by their own tests. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { CHANGE_CRITERIA_MAX } from "../../contracts/index.ts";
import { CHANGE_CRITERIA_LIMIT, type ChangeCriteria } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createChangeCriteriaRoutes } from "./index.ts";

type Vector = {
  name: string;
  request: {
    params: Record<string, string>;
    query?: Record<string, string>;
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
  "second-factor-required",
]);
const TOKEN = "izmisljeni-token-rada-000000000000000000001";
const TEACHER = {
  cookie: `__Host-ductus_session=${TOKEN}`,
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
};
const PATH = "/teacher/works/izmisljeni-rad-0001/change-criteria";
const LINK = { fromRevision: 2, toRevision: 5, blockId: "blok-1", criterionId: "sources" };

let running: Running | undefined;
const calls: unknown[][] = [];
const saved: string[] = [];
let reply: unknown = { status: "not_found" };

async function send(path: string, init: { method?: string; headers?: object; body?: string } = {}) {
  const port = {
    list: async (...args: unknown[]) => (calls.push(["list", ...args]), reply),
    set: async (...args: unknown[]) => (calls.push(["set", ...args]), reply),
  } as unknown as ChangeCriteria;
  running ??= await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createChangeCriteriaRoutes(port, (token) => saved.push(token)),
  });
  return fetch(`http://127.0.0.1:${running.port}/api/v1${path}`, init as RequestInit);
}
const put = (body: unknown, path = PATH) =>
  send(path, { method: "PUT", headers: TEACHER, body: JSON.stringify(body) });

afterEach(async () => {
  calls.length = 0;
  saved.length = 0;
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

const read = (query: string, path = PATH) =>
  send(`${path}?${query}`, { headers: { cookie: TEACHER.cookie } });

describe("teacher.change-criteria.get", () => {
  it.each(
    vectorsOf("teacher.change-criteria.get")
      .filter((v) => !FRAMING.has(v.name))
      .map((v) => [v.name, v] as const),
  )("vector %s", async (_name, v) => {
    const query = new URLSearchParams(v.request.query);
    const path = `/teacher/works/${v.request.params.documentId}/change-criteria?${query}`;
    await answersAs(v, path, "GET");
  });

  it("asks the port once with the session, the work and the pair", async () => {
    reply = { status: "ok", documentId: "oznaka-rada-0001", rubricVersion: 0, links: [] };
    const got = await read("toRevision=5&fromRevision=2");
    expect(got.status).toBe(200);
    // The id is the one the database port gives, a label while the names are hidden.
    expect(await got.json()).toMatchObject({ documentId: "oznaka-rada-0001" });
    expect(calls).toEqual([["list", TOKEN, "izmisljeni-rad-0001", 2, 5]]);
    expect(saved).toEqual([]);
  });

  it.each([
    "",
    "fromRevision=2",
    "toRevision=5",
    "fromRevision=&toRevision=5",
    "fromRevision=0&toRevision=5",
    "fromRevision=02&toRevision=5",
    "fromRevision=2&toRevision=5%0A",
    "fromRevision=2&toRevision=9007199254740992",
    "fromRevision=2&toRevision=5&toRevision=6",
    "fromRevision=2&toRevision=5&criterionId=sources",
  ])("the query %s is 422 and the port is not asked", async (query) => {
    expect((await read(query)).status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("a malformed work is 404 and does not reach the port", async () => {
    const got = await read("fromRevision=2&toRevision=5", "/teacher/works/%20rad/change-criteria");
    expect(got.status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("an answer outside the contract is 503, never sent", async () => {
    const links = [{ blockId: "blok 1", criterionId: "izmisljeni" }];
    reply = { status: "ok", documentId: "izmisljeni-rad-0001", rubricVersion: 1, links };
    const got = await read("fromRevision=2&toRevision=5");
    expect(got.status).toBe(503);
    expect(await got.text()).not.toMatch(/izmisljeni/u);
  });
});

describe("teacher.change-criterion.put", () => {
  it.each(
    vectorsOf("teacher.change-criterion.put")
      .filter((v) => !FRAMING.has(v.name))
      .map((v) => [v.name, v] as const),
  )("vector %s", async (_name, v) => {
    await answersAs(v, `/teacher/works/${v.request.params.documentId}/change-criteria`, "PUT");
  });

  it("asks the port once with the session, the work and the link, then records the use", async () => {
    reply = { status: "ok", rubricVersion: 3 };
    for (const criterionId of ["sources", null]) {
      const link = { ...LINK, criterionId };
      expect(await (await put(link)).json()).toEqual({ ...link, rubricVersion: 3 });
    }
    expect(calls).toEqual([
      ["set", TOKEN, "izmisljeni-rad-0001", LINK],
      ["set", TOKEN, "izmisljeni-rad-0001", { ...LINK, criterionId: null }],
    ]);
    expect(saved).toEqual([TOKEN, TOKEN]);
  });

  it("a refused link records no use", async () => {
    expect((await put(LINK)).status).toBe(404);
    expect(saved).toEqual([]);
  });

  it.each([
    ["nothing", {}],
    ["no criterion", { ...LINK, criterionId: undefined }],
    ["an empty criterion", { ...LINK, criterionId: "" }],
    ["a criterion in capitals", { ...LINK, criterionId: "Sources" }],
    ["a line feed after the criterion", { ...LINK, criterionId: "sources\n" }],
    ["an empty block", { ...LINK, blockId: "" }],
    ["a block of 129 characters", { ...LINK, blockId: "b".repeat(129) }],
    ["a revision as text", { ...LINK, fromRevision: "2" }],
    ["revision zero", { ...LINK, fromRevision: 0 }],
    ["a fraction", { ...LINK, toRevision: 5.5 }],
    ["an author", { ...LINK, authorId: "izmisljeni" }],
  ])("a body with %s is 422 and the port is not asked", async (_name, body) => {
    expect((await put(body)).status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("the longest link fits the body limit", async () => {
    reply = { status: "ok", rubricVersion: 0 };
    const longest = {
      fromRevision: Number.MAX_SAFE_INTEGER,
      toRevision: Number.MAX_SAFE_INTEGER,
      blockId: "b".repeat(128),
      criterionId: "c".repeat(32),
    };
    expect((await put(longest)).status).toBe(200);
  });

  it("a malformed work is 404 and does not reach the port", async () => {
    expect((await put(LINK, "/teacher/works/%20rad/change-criteria")).status).toBe(404);
    expect(calls).toEqual([]);
  });
});

it("the contract and the database allow the same number of links", () => {
  expect(CHANGE_CRITERIA_LIMIT).toBe(CHANGE_CRITERIA_MAX);
});
