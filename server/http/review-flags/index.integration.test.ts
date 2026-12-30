// GET /api/v1/works/{documentId}/review-flags (IDE-F3-SRV-ZASTAVICE-PRAGOVI) on a real server with
// the real pipeline, over a fake facts port and a fake slug reader: the contract vectors, the
// institution's thresholds (none by default, set only for its own faculty), the class average
// only from five students, the 404 of a work the teacher does not read, and 503 for a failing
// port. All values are invented.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, describe, expect, it } from "vitest";

import type { ReviewFlagFacts, ReviewFlagsRead } from "../../database/index.ts";
import {
  readReviewFlagsSettingFile,
  REVIEW_FLAGS_SETTING_FORMAT,
} from "../../review-flags/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import type { SlugReader } from "../autotyper-flag/index.ts";
import { createReviewFlagsRoute } from "./index.ts";

type Vector = {
  name: string;
  request: { params: { documentId: string }; headers?: Record<string, string> };
  response: { status: number; body: Record<string, unknown> };
};
const VECTORS = (
  JSON.parse(
    readFileSync(
      new URL("../../contracts/vectors/work.review-flags.get.json", import.meta.url),
      "utf8",
    ),
  ) as { vectors: Vector[] }
).vectors;
const vector = (name: string) => VECTORS.find((v) => v.name === name)!;
const COOKIE = vector("for-review").request.headers!;
const ORIGIN = "https://ductura.example.invalid";

const ROOT = mkdtempSync(join(tmpdir(), "review-flags-route-"));
mkdirSync(join(ROOT, "izmisljeni-fakultet"));
writeFileSync(
  join(ROOT, "izmisljeni-fakultet", "review-flags.json"),
  JSON.stringify({
    format: REVIEW_FLAGS_SETTING_FORMAT,
    fastWritingInputsPerMinute: 600,
    fewRevisionsChanges: 10,
  }),
);
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const facts = (
  pastedPercent: number | null,
  medianGapMs: number | null,
  changes: number | null,
): ReviewFlagFacts => ({ pastedPercent, medianGapMs, changes });
const OWN = facts(34.5, 150, 6);
// Eight classmates (the owner included); one has no rhythm, so seven measure the speed.
const CLASS = [
  OWN,
  facts(0, 200, 40),
  facts(10, 250, 50),
  facts(5, 300, 60),
  facts(20, 100, 30),
  facts(8, 400, 45),
  facts(10.9, null, 52),
  facts(10, 120, 50),
];

let read: () => Promise<ReviewFlagsRead>;
let slug: string | null | "unavailable";
const calls: string[] = [];
let running: Running | undefined;

async function get(documentId: string, headers: Record<string, string> = COOKIE) {
  const readSlug: SlugReader = async () => slug;
  running ??= await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: [
      createReviewFlagsRoute({
        read: async (_token, id) => (calls.push(id), read()),
        readSlug,
        setting: (s) => readReviewFlagsSettingFile(ROOT, s),
      }),
    ],
  });
  const response = await fetch(
    `http://127.0.0.1:${running.port}/api/v1/works/${encodeURIComponent(documentId)}/review-flags`,
    { headers },
  );
  return {
    status: response.status,
    cache: response.headers.get("cache-control"),
    body: (await response.json()) as Record<string, unknown>,
  };
}

afterEach(async () => {
  calls.length = 0;
  await running?.close();
  running = undefined;
});

describe("work.review-flags.get", () => {
  it("flags the work against the faculty's thresholds with the class average", async () => {
    read = async () => ({
      status: "ok",
      own: OWN,
      pastedThresholdPercent: 20,
      classmates: CLASS,
    });
    slug = "izmisljeni-fakultet";
    const got = await get("izmisljeni-rad-0001");
    expect(got.status).toBe(200);
    expect(got.cache).toBe("no-store");
    expect(got.body).toEqual({
      rule: "review-flags-v1",
      flags: [
        {
          kind: "pasted",
          measured: 34.5,
          unit: "percent",
          threshold: 20,
          state: "for_review",
          classComparison: { status: "available", average: 12.3, students: 8 },
        },
        {
          kind: "fast_writing",
          measured: 400,
          unit: "inputs_per_minute",
          threshold: 600,
          state: "in_line",
          classComparison: { status: "available", average: 341.4, students: 7 },
        },
        {
          kind: "few_revisions",
          measured: 6,
          unit: "changes",
          threshold: 10,
          state: "for_review",
          classComparison: { status: "available", average: 41.6, students: 8 },
        },
      ],
    });
    expect(got.body).toEqual(vector("for-review").response.body);
    expect(calls).toEqual(["izmisljeni-rad-0001"]);
  });

  it.each([
    ["another faculty without the file", "drugi-fakultet"],
    ["a session with no institution", null],
  ])("sets no threshold of its own and hides a class of four (%s)", async (_name, s) => {
    slug = s;
    read = async () => ({
      status: "ok",
      own: facts(4.2, 240, 57),
      pastedThresholdPercent: null,
      classmates: CLASS.slice(0, 4),
    });
    expect((await get("izmisljeni-rad-0001")).body).toEqual(
      vector("thresholds-not-set").response.body,
    );
  });

  it("is off where nothing is measured", async () => {
    slug = "drugi-fakultet";
    read = async () => ({
      status: "ok",
      own: facts(null, null, null),
      pastedThresholdPercent: 20,
      classmates: [],
    });
    const body = (await get("izmisljeni-rad-0001")).body as { flags: { state: string }[] };
    expect(body.flags.map((flag) => flag.state)).toEqual(["off", "off", "off"]);
  });

  it("gives 401 without a session, before the port", async () => {
    read = async () => ({ status: "unavailable" });
    const got = await get("izmisljeni-rad-0001", {});
    expect(got.status).toBe(401);
    expect(got.body.code).toBe("unauthorized");
    expect(calls).toEqual([]);
  });

  it.each([
    ["not_found", 404],
    ["unauthenticated", 401],
    ["unavailable", 503],
  ] as const)("maps the port's %s to %i", async (status, http) => {
    slug = "izmisljeni-fakultet";
    read = async () => ({ status });
    const got = await get("nepoznati-rad");
    expect(got.status).toBe(http);
    expect(got.body.status).toBe(http);
  });

  it("3-R07: the same work has no cached or partial flags during an outage", async () => {
    const id = "izmisljeni-rad-0001";
    slug = "izmisljeni-fakultet";
    const ready = (own: ReviewFlagFacts): ReviewFlagsRead => ({
      status: "ok",
      own,
      pastedThresholdPercent: 20,
      classmates: [own],
    });
    read = async () => ready(OWN);
    const first = await get(id);
    expect(first.status).toBe(200);
    expect(first.body.flags).toContainEqual(
      expect.objectContaining({ kind: "pasted", state: "for_review" }),
    );

    for (const result of [{ status: "unavailable" } as const, ready(facts(150, 150, 6))]) {
      read = async () => result;
      const failed = await get(id);
      expect(failed.status).toBe(503);
      expect(failed.cache).toBe("no-store");
      expect(failed.body).not.toHaveProperty("flags");
    }

    read = async () => ready(facts(0, 500, 60));
    const recovered = await get(id);
    expect(recovered.status).toBe(200);
    expect(recovered.body.flags).toContainEqual(
      expect.objectContaining({ kind: "pasted", state: "in_line", measured: 0 }),
    );
    expect(calls).toEqual([id, id, id, id]);
  });

  it("gives 503 when the institution cannot be read", async () => {
    slug = "unavailable";
    read = async () => ({ status: "ok", own: OWN, pastedThresholdPercent: 20, classmates: [] });
    expect((await get("izmisljeni-rad-0001")).status).toBe(503);
  });

  it("gives 503, never a partial answer, for facts outside the contract", async () => {
    slug = "izmisljeni-fakultet";
    read = async () => ({
      status: "ok",
      own: facts(150, 150, 6),
      pastedThresholdPercent: 20,
      classmates: [],
    });
    expect((await get("izmisljeni-rad-0001")).status).toBe(503);
  });

  it("gives 404 for a malformed work before the port", async () => {
    read = async () => ({ status: "unavailable" });
    const got = await get(" izmisljeni-rad ");
    expect(got.status).toBe(404);
    expect(calls).toEqual([]);
  });
});
