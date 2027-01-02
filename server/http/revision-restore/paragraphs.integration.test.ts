// The restored paragraphs (R-205) on a real server with the real pipeline, over
// a fake port: every vector of both routes but the framing ones (the shared
// layers have their own tests), what the port is asked, a body that names more
// or less refused before the port, and 503 for an answer outside the contract.
// All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { ParagraphRestores } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createParagraphRestoreRoutes } from "./paragraphs.ts";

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
const vectorsOf = (id: string) =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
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
// The refusal without the second factor belongs to the shared layer and its own tests.
const SECOND_FACTOR = "second-factor-required";
const TOKEN = "izmisljeni-token-rada-000000000000000000001";
const STUDENT = {
  cookie: `__Host-ductus_session=${TOKEN}`,
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
};
const WORK = "izmisljeni-rad-0001";
const BLOCK = "00000000-0000-4000-8000-000000205001";
const ASKED = { fromRevision: 2, revision: 4, blockId: BLOCK };
const STATUS: Record<number, string> = { 401: "unauthenticated", 404: "not_found", 422: "invalid" };

let running: Running | undefined;
const calls: unknown[][] = [];
let reply: unknown;

async function ask(method: string, documentId: string, init: RequestInit = {}) {
  const port = {
    record: async (...args: unknown[]) => (calls.push(["record", ...args]), reply),
    read: async (...args: unknown[]) => (calls.push(["read", ...args]), reply),
  } as unknown as ParagraphRestores;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createParagraphRestoreRoutes(port),
  });
  const url = `http://127.0.0.1:${running.port}/api/v1/works/${documentId}/paragraph-restores`;
  return fetch(url, { method, ...init });
}

afterEach(async () => {
  calls.length = 0;
  reply = { status: "not_found" };
  await running?.close();
  running = undefined;
});

describe.each(["work.paragraph-restores.post", "work.paragraph-restores.get"])("%s", (id) => {
  const vectors = vectorsOf(id).filter((v) => !FRAMING.has(v.name) && v.name !== SECOND_FACTOR);
  it.each(vectors.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    const { status, body } = v.response;
    reply =
      status === 200 ? { status: "ok", ...body } : { status: STATUS[status] ?? "unavailable" };
    const sent = v.request.rawBody ?? (v.request.body && JSON.stringify(v.request.body));
    const got = await ask(id.endsWith("post") ? "POST" : "GET", v.request.params.documentId!, {
      headers: v.request.headers ?? {},
      ...(typeof sent === "string" ? { body: sent } : {}),
    });
    expect(got.status).toBe(status);
    expect(await got.json()).toEqual(
      status < 300 ? body : { ...body, requestId: got.headers.get("x-request-id") },
    );
  });
});

it("asks the port once with the session, the work and the paragraph", async () => {
  reply = { status: "ok", outcome: "recorded", revision: 4 };
  const got = await ask("POST", WORK, { headers: STUDENT, body: JSON.stringify(ASKED) });
  expect(await got.json()).toEqual({ outcome: "recorded", revision: 4 });
  expect(calls).toEqual([["record", TOKEN, WORK, ASKED]]);
});

it("reads with the session and the work alone", async () => {
  reply = { status: "ok", restores: [] };
  const got = await ask("GET", WORK, { headers: { cookie: STUDENT.cookie } });
  expect(await got.json()).toEqual({ restores: [] });
  expect(calls).toEqual([["read", TOKEN, WORK]]);
});

it.each([
  ["an unknown extra field", { ...ASKED, text: "izmišljeno" }],
  ["no paragraph", { fromRevision: 2, revision: 4 }],
  ["a malformed paragraph", { ...ASKED, blockId: "odlomak" }],
  ["no target revision", { fromRevision: 2, blockId: BLOCK }],
  ["a target equal to the source", { ...ASKED, revision: 2 }],
  ["a target before the source", { ...ASKED, revision: 1 }],
  ["revision 0", { ...ASKED, fromRevision: 0 }],
  ["a revision as text", { ...ASKED, revision: "4" }],
  ["a list", [ASKED]],
])("refuses %s before the port", async (_name, body) => {
  const got = await ask("POST", WORK, { headers: STUDENT, body: JSON.stringify(body) });
  expect(got.status).toBe(422);
  expect(calls).toEqual([]);
});

it.each(["POST", "GET"])("never asks the port for a malformed work (%s)", async (method) => {
  const init = method === "POST" ? { body: JSON.stringify(ASKED) } : {};
  const got = await ask(method, "%00", { headers: STUDENT, ...init });
  expect(got.status).toBe(404);
  expect(calls).toEqual([]);
});

it.each([
  ["POST", { status: "ok", outcome: "recorded" }],
  ["POST", { status: "ok", outcome: "no_matching_revision", revision: 4 }],
  ["GET", { status: "ok", restores: [{ ...ASKED, segmentHash: "a".repeat(64) }] }],
  ["GET", { status: "ok" }],
])("answers 503 for an answer outside the contract (%s %j)", async (method, answer) => {
  reply = answer;
  const init = method === "POST" ? { body: JSON.stringify(ASKED) } : {};
  const got = await ask(method, WORK, { headers: STUDENT, ...init });
  expect(got.status).toBe(503);
});
