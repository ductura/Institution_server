// The notes on named versions (ED-POB-54-SRV) on a real server with the real
// pipeline, over a fake port: the vectors of the contract, malformed input
// refused before the port, and 503 for an answer outside the contract. The
// framing vectors (origin, size, stream) belong to the shared layers and are
// covered by their own tests. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { VERSION_NOTE_MAX } from "../../contracts/index.ts";
import { VERSION_NOTE_LIMIT, type VersionNotes } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createVersionNotesRoutes } from "./index.ts";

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
]);
const TOKEN = "izmisljeni-token-rada-000000000000000000001";
const STUDENT = {
  cookie: `__Host-ductus_session=${TOKEN}`,
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
};
const WORK = "/works/izmisljeni-rad-0001";
const NOTE = `${WORK}/checkpoints/3/note`;

let running: Running | undefined;
const calls: unknown[][] = [];
let reply: unknown = { status: "not_found" };

async function send(path: string, init: { method?: string; headers?: object; body?: string } = {}) {
  const port = {
    list: async (...args: unknown[]) => (calls.push(["list", ...args]), reply),
    set: async (...args: unknown[]) => (calls.push(["set", ...args]), reply),
  } as unknown as VersionNotes;
  running ??= await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createVersionNotesRoutes(port),
  });
  return fetch(`http://127.0.0.1:${running.port}/api/v1${path}`, init as RequestInit);
}
const put = (body: unknown, path = NOTE) =>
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

describe("work.version-notes.get", () => {
  it.each(vectorsOf("work.version-notes.get").map((v) => [v.name, v] as const))(
    "vector %s",
    async (_name, v) => {
      const query = v.request.query ? `?${new URLSearchParams(v.request.query)}` : "";
      await answersAs(v, `/works/${v.request.params.documentId}/version-notes${query}`, "GET");
    },
  );

  it("asks the port once with the session, the work and the page", async () => {
    reply = { status: "ok", notes: [], nextBeforeRevision: null };
    const headers = { cookie: STUDENT.cookie };
    expect((await send(`${WORK}/version-notes`, { headers })).status).toBe(200);
    expect((await send(`${WORK}/version-notes?beforeRevision=7`, { headers })).status).toBe(200);
    expect(calls).toEqual([
      ["list", TOKEN, "izmisljeni-rad-0001", null],
      ["list", TOKEN, "izmisljeni-rad-0001", 7],
    ]);
  });

  it.each([
    "beforeRevision=",
    "beforeRevision=0",
    "beforeRevision=07",
    "beforeRevision=7%0A",
    "beforeRevision=9007199254740992",
    "beforeRevision=7&beforeRevision=6",
    "after=7",
  ])("the query %s is 422 and the port is not asked", async (query) => {
    const got = await send(`${WORK}/version-notes?${query}`, {
      headers: { cookie: STUDENT.cookie },
    });
    expect(got.status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("an answer outside the contract is 503, never sent", async () => {
    reply = { status: "ok", notes: [{ revision: 3, note: " Uvod" }], nextBeforeRevision: null };
    const got = await send(`${WORK}/version-notes`, { headers: { cookie: STUDENT.cookie } });
    expect(got.status).toBe(503);
    expect(await got.text()).not.toMatch(/Uvod/);
  });
});

describe("work.version-note.put", () => {
  it.each(
    vectorsOf("work.version-note.put")
      .filter((v) => !FRAMING.has(v.name))
      .map((v) => [v.name, v] as const),
  )("vector %s", async (_name, v) => {
    const { documentId, revision } = v.request.params;
    await answersAs(v, `/works/${documentId}/checkpoints/${revision}/note`, "PUT");
  });

  it("asks the port once with the session, the work, the version and the note", async () => {
    reply = { status: "ok" };
    expect(await (await put({ note: "Prvi\ndrugi" })).json()).toEqual({
      revision: 3,
      note: "Prvi\ndrugi",
    });
    expect(await (await put({ note: null })).json()).toEqual({ revision: 3, note: null });
    expect(calls).toEqual([
      ["set", TOKEN, "izmisljeni-rad-0001", 3, "Prvi\ndrugi"],
      ["set", TOKEN, "izmisljeni-rad-0001", 3, null],
    ]);
  });

  it.each([
    ["no note", {}],
    ["an empty note", { note: "" }],
    ["a space at an end", { note: "Uvod " }],
    ["a line feed at an end", { note: "Uvod\n" }],
    ["a tab", { note: "Uvod\tkraj" }],
    ["a bidi control", { note: "Uvod\u202ekraj" }],
    ["501 code points", { note: "a".repeat(501) }],
    ["a number", { note: 7 }],
    ["another field", { note: "Uvod", revision: 4 }],
  ])("a body with %s is 422 and the port is not asked", async (_name, body) => {
    expect((await put(body)).status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("the longest note, escaped, fits the body limit", async () => {
    reply = { status: "ok" };
    const got = await send(NOTE, {
      method: "PUT",
      headers: STUDENT,
      body: `{"note":"${"\\ud83d\\ude00".repeat(VERSION_NOTE_MAX)}"}`,
    });
    expect(got.status).toBe(200);
    expect(VERSION_NOTE_LIMIT).toBe(VERSION_NOTE_MAX);
  });

  it("a malformed version is 422 and a malformed work 404, and neither reaches the port", async () => {
    for (const revision of ["0", "03", "x", "9007199254740992"]) {
      expect((await put({ note: "Uvod" }, `${WORK}/checkpoints/${revision}/note`)).status).toBe(
        422,
      );
    }
    expect((await put({ note: "Uvod" }, "/works/%20rad/checkpoints/3/note")).status).toBe(404);
    expect(calls).toEqual([]);
  });
});
