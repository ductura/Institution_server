// GET /api/v1/works/{documentId}/autotyper-flag (A1-AUTOTIPKAC-ZASTAVICA, C14) on a real server
// with the real pipeline, over a fake rhythm port and a fake slug reader: the contract vectors,
// the institution's setting (off by default, on only for its own faculty), the 404 of another's
// or a malformed work, and 503 for a failing port. All values are invented.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, describe, expect, it } from "vitest";

import type { InputRhythm } from "../../database/index.ts";
import { AUTOTYPER_SETTING_FORMAT, readAutotyperSettingFile } from "../../review-flags/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createAutotyperFlagRoute, type SlugReader } from "./index.ts";

type Vector = {
  name: string;
  request: { params: { documentId: string }; headers?: Record<string, string> };
  response: { status: number; body: Record<string, unknown> };
};
const VECTORS = (
  JSON.parse(
    readFileSync(
      new URL("../../contracts/vectors/work.autotyper-flag.get.json", import.meta.url),
      "utf8",
    ),
  ) as { vectors: Vector[] }
).vectors;
const vector = (name: string) => VECTORS.find((v) => v.name === name)!;
const COOKIE = vector("for-review").request.headers!;
const ORIGIN = "https://ductura.example.invalid";

const ROOT = mkdtempSync(join(tmpdir(), "autotyper-route-"));
mkdirSync(join(ROOT, "izmisljeni-fakultet"));
writeFileSync(
  join(ROOT, "izmisljeni-fakultet", "autotyper-flag.json"),
  JSON.stringify({ format: AUTOTYPER_SETTING_FORMAT, enabled: true }),
);
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const machine = (id: string) => ({
  id,
  gapsMs: Array.from({ length: 40 }, () => 80),
  recordedAt: "2026-11-30T10:00:00.000Z",
});
const human = (id: string) => ({
  id,
  gapsMs: Array.from({ length: 40 }, (_, i) => 60 + ((i * 97) % 241)),
  recordedAt: "2026-11-30T10:01:00.000Z",
});

type ReadResult = Awaited<ReturnType<InputRhythm["read"]>>;
let read: () => Promise<ReadResult>;
let slug: string | null | "unavailable";
const calls: string[] = [];
let shown: boolean | "unavailable" = true;
const asked: string[] = [];
let running: Running | undefined;

async function get(documentId: string, headers: Record<string, string> = COOKIE) {
  const rhythm = {
    read: async (_token: string, id: string) => (calls.push(id), read()),
  };
  const readSlug: SlugReader = async () => slug;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: [
      createAutotyperFlagRoute({
        rhythm,
        readSlug,
        setting: (s) => readAutotyperSettingFile(ROOT, s),
        shown: async (_token, id) => (asked.push(id), shown),
      }),
    ],
  });
  const response = await fetch(
    `http://127.0.0.1:${running.port}/api/v1/works/${encodeURIComponent(documentId)}/autotyper-flag`,
    { headers },
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

afterEach(async () => {
  calls.length = 0;
  asked.length = 0;
  shown = true;
  await running?.close();
  running = undefined;
});

describe("work.autotyper-flag.get", () => {
  it("marks a work for review from two machine-like bursts when the faculty switched it on", async () => {
    read = async () => ({
      status: "ok",
      bursts: [machine("a"), human("b"), machine("c")],
    });
    slug = "izmisljeni-fakultet";
    const got = await get("izmisljeni-rad-0001");
    expect(got).toEqual({
      status: 200,
      body: {
        enabled: true,
        rule: "rhythm-uniformity-v1",
        forReview: true,
        burstsChecked: 3,
        machineLikeBursts: 2,
      },
    });
    expect(calls).toEqual(["izmisljeni-rad-0001"]);
  });

  it("does not mark an uneven rhythm, nor a work whose rhythm the teacher switched off", async () => {
    slug = "izmisljeni-fakultet";
    read = async () => ({ status: "ok", bursts: [human("a"), human("b"), machine("c")] });
    expect((await get("izmisljeni-rad-0001")).body).toMatchObject({
      enabled: true,
      forReview: false,
      machineLikeBursts: 1,
    });
    await running?.close();
    read = async () => ({ status: "ok", bursts: [] });
    expect((await get("izmisljeni-rad-0001")).body).toEqual({
      enabled: true,
      rule: "rhythm-uniformity-v1",
      forReview: false,
      burstsChecked: 0,
      machineLikeBursts: 0,
    });
  });

  it.each([
    ["another faculty without the file", "drugi-fakultet"],
    ["a session with no institution", null],
  ])("judges nothing while the setting is off (%s)", async (_name, s) => {
    slug = s;
    read = async () => ({ status: "ok", bursts: [machine("a"), machine("b"), machine("c")] });
    expect(await get("izmisljeni-rad-0001")).toEqual({
      status: 200,
      body: vector("setting-off").response.body,
    });
  });

  it("judges nothing once the teacher switched the flag off for the course (EF-217)", async () => {
    slug = "izmisljeni-fakultet";
    shown = false;
    read = async () => ({ status: "ok", bursts: [machine("a"), machine("b"), machine("c")] });
    expect(await get("izmisljeni-rad-0001")).toEqual({
      status: 200,
      body: vector("setting-off").response.body,
    });
    expect(asked).toEqual(["izmisljeni-rad-0001"]);
  });

  it("gives 503, never the flag, when the switch of the course cannot be read", async () => {
    slug = "izmisljeni-fakultet";
    shown = "unavailable";
    read = async () => ({ status: "ok", bursts: [machine("a"), machine("b"), machine("c")] });
    expect((await get("izmisljeni-rad-0001")).status).toBe(503);
  });

  it("does not ask for the switch of the course while the faculty has the flag off", async () => {
    slug = null;
    shown = "unavailable";
    read = async () => ({ status: "ok", bursts: [machine("a"), machine("b")] });
    expect((await get("izmisljeni-rad-0001")).status).toBe(200);
    expect(asked).toEqual([]);
  });

  it("answers the success vectors exactly", async () => {
    slug = "izmisljeni-fakultet";
    read = async () => ({ status: "ok", bursts: [machine("a"), machine("b"), machine("c")] });
    const got = await get("izmisljeni-rad-0001");
    expect(Object.keys(got.body).sort()).toEqual(
      Object.keys(vector("for-review").response.body).sort(),
    );
  });

  it("gives 401 without a session, before the port", async () => {
    read = async () => ({ status: "ok", bursts: [] });
    const got = await get("izmisljeni-rad-0001", {});
    expect(got.status).toBe(401);
    expect(got.body.code).toBe("unauthorized");
    expect(calls).toEqual([]);
  });

  it.each([
    ["not_found", 404],
    ["invalid", 404],
    ["unauthenticated", 401],
    ["unavailable", 503],
  ] as const)("maps the port's %s to %i", async (status, http) => {
    slug = "izmisljeni-fakultet";
    read = async () => ({ status });
    const got = await get("nepoznati-rad");
    expect(got.status).toBe(http);
    expect(got.body.status).toBe(http);
  });

  it("gives 503 when the institution cannot be read", async () => {
    slug = "unavailable";
    read = async () => ({ status: "ok", bursts: [machine("a"), machine("b")] });
    expect((await get("izmisljeni-rad-0001")).status).toBe(503);
  });

  it("gives 404 for a malformed work before the port", async () => {
    read = async () => ({ status: "ok", bursts: [] });
    const got = await get(" izmisljeni-rad ");
    expect(got.status).toBe(404);
    expect(calls).toEqual([]);
  });
});
