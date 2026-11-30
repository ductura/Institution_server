// GET /api/v1/me/isvu-sync (SRV-DS-ISVU-SINK) on a real server with the real
// pipeline, over a fake reader: every contract vector, 401 for a session the
// database does not know, and 503 for an answer the contract does not accept.
// All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { MyIsvuSyncResult } from "../database/index.ts";

import { createDatabases } from "./databases.ts";
import { createIsvuSyncRoute } from "./isvu-sync.ts";
import { createLayers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";

type Vector = {
  name: string;
  request: { headers?: Record<string, string> };
  response: { status: number; body: Record<string, unknown> };
};
const VECTORS = (
  JSON.parse(
    readFileSync(
      new URL("../contracts/vectors/profile.isvu-sync.get.json", import.meta.url),
      "utf8",
    ),
  ) as { vectors: Vector[] }
).vectors;
const COOKIE = VECTORS[0]!.request.headers!.cookie!;

let running: Running | undefined;
const calls: string[] = [];
let answer: () => Promise<MyIsvuSyncResult> = async () => ({
  ok: false,
  reason: "unauthenticated",
});

async function start(): Promise<string> {
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: [createIsvuSyncRoute((token) => (calls.push(token), answer()))],
  });
  return `http://127.0.0.1:${running.port}/api/v1/me/isvu-sync`;
}

afterEach(async () => {
  calls.length = 0;
  answer = async () => ({ ok: false, reason: "unauthenticated" });
  await running?.close();
  running = undefined;
});

describe("profile.isvu-sync.get", () => {
  it("the vectors hold a synced member and an unrecognised person", () => {
    const bodies = VECTORS.filter((v) => v.response.status === 200).map((v) => v.response.body);
    expect(bodies).toContainEqual({ syncedAt: "2026-11-21T09:30:00.000Z", unrecognized: false });
    expect(bodies).toContainEqual({ syncedAt: null, unrecognized: true });
  });

  it.each(VECTORS.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    answer = async () => {
      if (v.response.status === 503) throw new Error("izmisljena greska baze");
      if (v.response.status === 200) return { ok: true, value: v.response.body as never };
      return { ok: false, reason: "unauthenticated" };
    };
    const base = await start();
    const got = await fetch(
      base,
      v.request.headers === undefined ? {} : { headers: v.request.headers },
    );
    expect(got.status).toBe(v.response.status);
    expect(got.headers.get("cache-control")).toBe("no-store");
    const body = (await got.json()) as Record<string, unknown>;
    if (v.response.status === 200) expect(body).toEqual(v.response.body);
    else expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
    const reached = [200, 503].includes(v.response.status);
    expect(calls).toEqual(reached ? [v.request.headers!.cookie!.split("=")[1]] : []);
  });

  it("without a counted import the time is null and the person is not unrecognised", async () => {
    answer = async () => ({ ok: true, value: { syncedAt: null, unrecognized: false } });
    const got = await fetch(await start(), { headers: { cookie: COOKIE } });
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual({ syncedAt: null, unrecognized: false });
  });

  it("a session the database does not know is 401", async () => {
    const got = await fetch(await start(), { headers: { cookie: COOKIE } });
    expect(got.status).toBe(401);
  });

  it.each([
    ["a time without milliseconds", { syncedAt: "2026-11-21T09:30:00Z", unrecognized: false }],
    ["a text unrecognized", { syncedAt: null, unrecognized: "true" }],
    ["an extra field", { syncedAt: null, unrecognized: true, courseId: "k1" }],
  ])("an answer outside the contract is 503: %s", async (_label, value) => {
    answer = async () => ({ ok: true, value: value as never });
    const got = await fetch(await start(), { headers: { cookie: COOKIE } });
    expect(got.status).toBe(503);
  });
});
