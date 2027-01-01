// The switches of a course's analytics (EF-217) on a real server with the real
// pipeline, over a fake port: the success and refusal vectors of the contracts,
// the port never asked for a malformed id or a body that is not exactly the
// contract's, the faculty's own setting of the autotyper flag, and 503 for a
// failing port. The framing vectors belong to the shared layers and are covered
// by their own tests. All values are invented.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, describe, expect, it } from "vitest";

import { SECOND_FACTOR_VECTOR } from "../../contracts/index.ts";
import type { CourseAnalytics } from "../../database/index.ts";
import { AUTOTYPER_SETTING_FORMAT, readAutotyperSettingFile } from "../../review-flags/index.ts";
import type { SlugReader } from "../autotyper-flag/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createCourseAnalyticsRoutes } from "./index.ts";

type Entry = { kind: string; shown: boolean };
type Vector = {
  name: string;
  request: {
    params: Record<string, string>;
    headers?: Record<string, string>;
    body?: unknown;
    rawBody?: string;
  };
  response: { status: number; body: Record<string, unknown> & { analytics?: Entry[] } };
};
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
const vectorsOf = (id: string): Vector[] =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors.filter((v) => v.name !== SECOND_FACTOR_VECTOR && !FRAMING.has(v.name));

const course = (p: Record<string, string>) => `/teacher/courses/${p.courseId}/analytics`;
const ROUTES = [
  { id: "teacher.course-analytics.get", method: "GET", path: course },
  { id: "teacher.course-analytics.put", method: "PUT", path: course },
  {
    id: "student.assignment-analytics.get",
    method: "GET",
    path: (p: Record<string, string>) => `/student/assignments/${p.assignmentId}/analytics`,
  },
] as const;

const ROOT = mkdtempSync(join(tmpdir(), "course-analytics-route-"));
mkdirSync(join(ROOT, "izmisljeni-fakultet"));
writeFileSync(
  join(ROOT, "izmisljeni-fakultet", "autotyper-flag.json"),
  JSON.stringify({ format: AUTOTYPER_SETTING_FORMAT, enabled: true }),
);
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

let running: Running | undefined;
const calls: unknown[][] = [];
let slug: Awaited<ReturnType<SlugReader>> = null;
let reply: () => Promise<unknown> = async () => ({ status: "not_found" });

async function start(): Promise<string> {
  const port = Object.fromEntries(
    ["read", "setEnabled", "readForStudent"].map((name) => [
      name,
      (...args: unknown[]) => (calls.push([name, ...args]), reply()),
    ]),
  ) as unknown as CourseAnalytics;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createCourseAnalyticsRoutes({
      analytics: port,
      readSlug: async () => slug,
      setting: (s) => readAutotyperSettingFile(ROOT, s),
    }),
  });
  return `http://127.0.0.1:${running.port}/api/v1`;
}

afterEach(async () => {
  calls.length = 0;
  slug = null;
  reply = async () => ({ status: "not_found" });
  await running?.close();
  running = undefined;
});

const send = (base: string, method: string, path: string, v: Vector["request"]) =>
  fetch(base + path, {
    method,
    headers: v.headers ?? {},
    ...(v.rawBody !== undefined || v.body !== undefined
      ? { body: v.rawBody ?? JSON.stringify(v.body) }
      : {}),
  });

function portAnswer({ response: { status, body } }: Vector): unknown {
  if (status === 200) return { status: "ok", ...body };
  if (status === 401) return { status: "unauthenticated" };
  if (status === 404) return { status: "not_found" };
  if (status === 409) return { status: "conflict" };
  if (status === 422) return { status: "invalid" };
  return { status: "unavailable" };
}

describe.each(ROUTES.map((r) => [r.id, r] as const))("%s", (id, route) => {
  const vectors = vectorsOf(id);
  it.each(vectors.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    reply = async () => portAnswer(v);
    const autotyper = v.response.body.analytics?.find((e) => e.kind === "autotyper_flag");
    slug = autotyper?.shown === true ? "izmisljeni-fakultet" : null;
    const got = await send(await start(), route.method, route.path(v.request.params), v.request);
    expect(got.status).toBe(v.response.status);
    const body = (await got.json()) as Record<string, unknown>;
    if (v.response.status < 300) expect(body).toEqual(v.response.body);
    else expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
  });

  const ok = vectors.find((v) => v.response.status === 200)!;

  it("gives 404 for a malformed id before the port", async () => {
    const got = await send(
      await start(),
      route.method,
      route.path({ courseId: "nije-uuid", assignmentId: "nije-uuid" }),
      ok.request,
    );
    expect(got.status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("lists the autotyper flag as shown only where the faculty has it on", async () => {
    const all = ok.response.body.analytics!.map((e) => ({ ...e, shown: true }));
    reply = async () => ({ status: "ok", analytics: all });
    const shownFor = async (name: string | null) => {
      slug = name;
      const base = await start();
      const got = await send(base, route.method, route.path(ok.request.params), ok.request);
      await running?.close();
      running = undefined;
      return ((await got.json()) as { analytics: Entry[] }).analytics
        .filter((e) => !e.shown)
        .map((e) => e.kind);
    };
    expect(await shownFor("izmisljeni-fakultet")).toEqual([]);
    expect(await shownFor("drugi-fakultet")).toEqual(["autotyper_flag"]);
    expect(await shownFor(null)).toEqual(["autotyper_flag"]);
  });

  it.each([
    ["the port fails", "izmisljeni-fakultet", { status: "unavailable" }],
    ["the faculty cannot be read", "unavailable", { status: "ok", ...ok.response.body }],
    ["the port answers outside the contract", null, { status: "ok", analytics: [] }],
  ])("gives 503 when %s", async (_name, s, answer) => {
    slug = s;
    reply = async () => answer;
    const got = await send(await start(), route.method, route.path(ok.request.params), ok.request);
    expect(got.status).toBe(503);
  });
});

describe("the body of the switch", () => {
  const ok = vectorsOf("teacher.course-analytics.put").find((v) => v.response.status === 200)!;
  it.each([
    ["an unknown analytic", { kind: "input_rhythm", enabled: false }],
    ["no analytic", { enabled: false }],
    ["a text in place of the switch", { kind: "review_flags", enabled: "false" }],
    ["one more key", { kind: "review_flags", enabled: false, assignmentId: "a" }],
  ])("with %s is 422 and the port is not asked", async (_name, body) => {
    const got = await send(await start(), "PUT", course(ok.request.params), {
      ...ok.request,
      body,
    });
    expect(got.status).toBe(422);
    expect(calls).toEqual([]);
  });
});
