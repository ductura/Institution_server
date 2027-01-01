// R-11: GET /api/v1/works/{documentId}/replay-drawing-versions on a real
// server with the real pipeline, over a stubbed database answer: the vectors of
// the contract, a malformed work, and 503 for a row outside the contract. The
// database itself is in work-drawings.pg.integration.test.ts. All values are
// invented.
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { replayDrawingVersionsRoute } from "./index.ts";

type Version = { preview: Record<string, unknown> } & Record<string, unknown>;
type Vector = {
  name: string;
  request: { params: { documentId: string }; headers?: Record<string, string> };
  response: { status: number; body: Record<string, unknown> };
};
const file = new URL(
  "../../contracts/vectors/work.replay-drawing-versions.get.json",
  import.meta.url,
);
const VECTORS = (JSON.parse(readFileSync(file, "utf8")) as { vectors: Vector[] }).vectors
  // The refusal without the second factor belongs to the shared layer and its own tests.
  .filter((v) => v.name !== "second-factor-required");
const LISTED = VECTORS.find((v) => v.name === "listed")!;

// The database answer of the next request, and every call that reached it.
let answer: () => Promise<{ rows: unknown[] }>;
const calls: unknown[][] = [];
const withActor: WithActor = (token, run) =>
  run({
    query: (sql: string, params: unknown[]) => (calls.push([token, sql, params]), answer()),
  } as unknown as ActorTransaction);
const fails = (code: string) => async (): Promise<never> => {
  throw Object.assign(new Error(code), { code });
};
const rowsOf = (v: Vector) =>
  (v.response.body.drawingVersions as Version[]).map(({ preview, ...rest }) => ({
    ...rest,
    ...preview,
  }));

let server: Running;
beforeAll(async () => {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: [replayDrawingVersionsRoute(withRefs(withActor))],
  });
});
afterAll(async () => server.close());
beforeEach(() => {
  calls.length = 0;
  answer = async () => ({ rows: [] });
});
const read = ({ params, headers }: Vector["request"]) =>
  fetch(
    `http://127.0.0.1:${server.port}/api/v1/works/${params.documentId}/replay-drawing-versions`,
    { headers: headers ?? {} },
  );

describe("the versions of the drawings with their places", () => {
  it.each(VECTORS.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    const { status } = v.response;
    if (status === 200) answer = async () => ({ rows: rowsOf(v) });
    else answer = fails(status === 404 ? "ZD403" : "57014");
    const got = await read(v.request);
    expect(got.status).toBe(status);
    expect(got.headers.get("cache-control")).toBe("no-store");
    const body = (await got.json()) as Record<string, unknown>;
    if (status === 200) expect(body).toEqual(v.response.body);
    else expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
    expect(calls).toHaveLength(status === 401 ? 0 : 1);
  });

  it("a session that ended is 401", async () => {
    answer = fails("ZD401");
    expect((await read(LISTED.request)).status).toBe(401);
  });

  it("a malformed work is 404 and never reaches the database", async () => {
    const got = await read({ ...LISTED.request, params: { documentId: "nije%00rad" } });
    expect(got.status).toBe(404);
    expect(calls).toEqual([]);
  });

  it.each([
    ["an image type outside the contract", { mediaType: "image/jpeg" }],
    ["a version over the limit", { version: 101 }],
    ["an empty title", { title: "" }],
    ["a place that is not a hash", { afterSegmentHash: "seg-1" }],
  ])("a row with %s is 503, never a shorter list", async (_name, change) => {
    const [first, ...rest] = rowsOf(LISTED);
    answer = async () => ({ rows: [{ ...first, ...change }, ...rest] });
    expect((await read(LISTED.request)).status).toBe(503);
  });
});
