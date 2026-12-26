// The name of a saved point (SRV-ED-VERZIJA-TOCKA) on a real server with the
// real pipeline, over a fake port: the success and refusal vectors of the
// contract, a body that names a revision or a malformed name refused before
// the port, the port never asked for a malformed id, and 503 for an answer
// outside the contract. The
// framing vectors (origin, size, stream) belong to the shared layers and are
// covered by their own tests. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { POINT_NAME_MAX } from "../../contracts/index.ts";
import { POINT_NAME_LIMIT, type RevisionPoint } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createRevisionPointRoute } from "./index.ts";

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
const VECTORS = (
  JSON.parse(
    readFileSync(
      new URL("../../contracts/vectors/work.checkpoints.post.json", import.meta.url),
      "utf8",
    ),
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
const STUDENT = {
  cookie: "__Host-ductus_session=izmisljeni-token-rada-000000000000000000001",
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
};

let running: Running | undefined;
const calls: unknown[][] = [];
let reply: () => Promise<unknown> = async () => ({ status: "not_found" });

async function start(): Promise<string> {
  const record = ((...args: unknown[]) => (calls.push(args), reply())) as RevisionPoint;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: [createRevisionPointRoute(record)],
  });
  return `http://127.0.0.1:${running.port}/api/v1`;
}

afterEach(async () => {
  calls.length = 0;
  reply = async () => ({ status: "not_found" });
  await running?.close();
  running = undefined;
});

function portAnswer(v: Vector): unknown {
  const { status, body } = v.response;
  if (status === 200) return { status: "ok", ...body };
  if (status === 401) return { status: "unauthenticated" };
  if (status === 404) return { status: "not_found" };
  if (status === 422) return { status: "invalid" };
  return { status: "unavailable" };
}

const post = (
  base: string,
  documentId: string,
  init: { headers?: Record<string, string>; body?: string },
) => fetch(`${base}/works/${documentId}/checkpoints`, { method: "POST", ...init });

const NAME = "Prije preslagivanja Analize";

describe("work.checkpoints.post", () => {
  const vectors = VECTORS.filter((v) => !FRAMING.has(v.name));
  it.each(vectors.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    reply = async () => portAnswer(v);
    const base = await start();
    const got = await post(base, v.request.params.documentId!, {
      headers: v.request.headers ?? {},
      ...(v.request.rawBody !== undefined || v.request.body !== undefined
        ? { body: v.request.rawBody ?? JSON.stringify(v.request.body) }
        : {}),
    });
    expect(got.status).toBe(v.response.status);
    const body = (await got.json()) as Record<string, unknown>;
    if (v.response.status < 300) expect(body).toEqual(v.response.body);
    else expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
  });

  it("asks the port once with the session, the work and the name", async () => {
    reply = async () => ({ status: "ok", outcome: "saved", revision: 4 });
    const base = await start();
    const got = await post(base, "izmisljeni-rad-0001", {
      headers: STUDENT,
      body: JSON.stringify({ name: NAME }),
    });
    expect(await got.json()).toEqual({ outcome: "saved", revision: 4 });
    expect(calls).toEqual([
      ["izmisljeni-token-rada-000000000000000000001", "izmisljeni-rad-0001", NAME, undefined],
    ]);
  });

  it("passes the revision precondition to the owner transaction and reports stale input", async () => {
    reply = async () => ({ status: "invalid" });
    const got = await post(await start(), "izmisljeni-rad-0001", {
      headers: STUDENT,
      body: JSON.stringify({ name: NAME, expectedRevision: 3 }),
    });
    expect(got.status).toBe(422);
    expect(calls[0]!.slice(2)).toEqual([NAME, undefined, 3]);
  });

  it("ARH-S9b: passes the request key lower-cased", async () => {
    reply = async () => ({ status: "ok", outcome: "saved", revision: 4 });
    const base = await start();
    const got = await post(base, "izmisljeni-rad-0001", {
      headers: STUDENT,
      body: JSON.stringify({ name: NAME, requestKey: "0F0F0F0F-0000-4000-8000-0000000000AB" }),
    });
    expect(got.status).toBe(200);
    expect(calls[0]!.slice(2)).toEqual([NAME, "0f0f0f0f-0000-4000-8000-0000000000ab"]);
  });

  it.each([
    ["a revision the client claims for itself", { name: NAME, revision: 3 }],
    ["zero expected revision", { name: NAME, expectedRevision: 0 }],
    ["fractional expected revision", { name: NAME, expectedRevision: 1.5 }],
    ["unsafe expected revision", { name: NAME, expectedRevision: 2 ** 53 }],
    [
      "two conditions",
      { name: NAME, expectedRevision: 3, requestKey: "0f0f0f0f-0000-4000-8000-0000000000ab" },
    ],
    ["no name", {}],
    ["an empty name", { name: "" }],
    ["a space at either end", { name: " Uvod " }],
    ["a control character", { name: "Uvod\u0000" }],
    ["81 code points", { name: "a".repeat(81) }],
    ["a name that is a number", { name: 7 }],
    ["a malformed request key", { name: NAME, requestKey: "nije-uuid" }],
  ])("a body with %s is 422 and the port is not asked", async (_name, body) => {
    const base = await start();
    const got = await post(base, "izmisljeni-rad-0001", {
      headers: STUDENT,
      body: JSON.stringify(body),
    });
    expect(got.status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("80 code points outside the basic plane reach the port", async () => {
    reply = async () => ({ status: "ok", outcome: "saved", revision: 2 });
    const base = await start();
    const got = await post(base, "izmisljeni-rad-0001", {
      headers: STUDENT,
      body: JSON.stringify({ name: "😀".repeat(80) }),
    });
    expect(got.status).toBe(200);
  });

  it.each([
    ["an unknown outcome", { status: "ok", outcome: "recorded", revision: 3 }],
    ["saved without a revision", { status: "ok", outcome: "saved" }],
    ["already_saved without a revision", { status: "ok", outcome: "already_saved" }],
    ["nothing saved with a revision", { status: "ok", outcome: "no_saved_revision", revision: 3 }],
    ["revision 0", { status: "ok", outcome: "saved", revision: 0 }],
    ["a revision as text", { status: "ok", outcome: "saved", revision: "3" }],
    ["unavailable", { status: "unavailable" }],
  ])("%s is 503, never sent", async (_name, answer) => {
    reply = async () => answer;
    const base = await start();
    const got = await post(base, "izmisljeni-rad-0001", {
      headers: STUDENT,
      body: JSON.stringify({ name: NAME }),
    });
    expect(got.status).toBe(503);
    expect(await got.text()).not.toMatch(/"outcome|"revision/);
  });

  it("a malformed work id is 404 and never reaches the port", async () => {
    const base = await start();
    const got = await post(base, "%20nije-rad", {
      headers: STUDENT,
      body: JSON.stringify({ name: NAME }),
    });
    expect(got.status).toBe(404);
    expect(calls).toEqual([]);
  });
});

describe("the bound of a name", () => {
  it("the port and the contract refuse the same lengths", () => {
    expect(POINT_NAME_LIMIT).toBe(POINT_NAME_MAX);
  });
});
