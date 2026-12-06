// KOL-SRV-PRAVILA: the teacher's rules of a course on a real server with the real pipeline, over a
// fake port: every vector of teacher.course-passing-rules.get and .put (200, 401, 403, 404, 422,
// 503; the framing vectors of the PUT belong to the shared layers and are covered there), a body
// outside the contract refused before the port, the port never asked for a malformed id or a
// cross-site read, the id passed lowercase, and 503 for an answer outside the contract. All values
// are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { CoursePassingRulesPort } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createTeacherCoursePassingRulesRoutes } from "./index.ts";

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
const GET_VECTORS = vectorsOf("teacher.course-passing-rules.get");
const PUT_VECTORS = vectorsOf("teacher.course-passing-rules.put");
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
const TOKEN = "izmisljeni-token-nastavnika-000000000000001";
const TEACHER = {
  cookie: `__Host-ductus_session=${TOKEN}`,
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
};
const ID = "00000000-0000-4000-8000-0000000c0001";
const EMPTY = {
  elements: [],
  passThreshold: null,
  passThresholdUnit: null,
  signatureCondition: null,
  examCondition: null,
  partialValidity: null,
  gradeScale: [],
};

let running: Running | undefined;
const calls: unknown[][] = [];
let reply: () => Promise<unknown> = async () => ({ status: "not_found" });

async function start(): Promise<string> {
  const port: CoursePassingRulesPort = {
    read: (...args: unknown[]) =>
      (calls.push(["read", ...args]), reply()) as ReturnType<CoursePassingRulesPort["read"]>,
    write: (...args: unknown[]) =>
      (calls.push(["write", ...args]), reply()) as ReturnType<CoursePassingRulesPort["write"]>,
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createTeacherCoursePassingRulesRoutes(port),
  });
  return `http://127.0.0.1:${running.port}/api/v1/teacher/courses/`;
}

afterEach(async () => {
  calls.length = 0;
  reply = async () => ({ status: "not_found" });
  await running?.close();
  running = undefined;
});

function portAnswer(v: Vector): unknown {
  const { status, body } = v.response;
  if (status === 200) return { status: "read", ...body };
  if (status === 401) return { status: "unauthorized" };
  if (status === 403) return { status: "forbidden" };
  if (status === 404) return { status: "not_found" };
  if (status === 422) return { status: "invalid_input" };
  throw new Error("izmišljen kvar baze");
}

async function expectVector(got: Response, v: Vector): Promise<void> {
  expect(got.status).toBe(v.response.status);
  const body = (await got.json()) as Record<string, unknown>;
  if (v.response.status < 300) expect(body).toEqual(v.response.body);
  else expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
}

const put = (
  base: string,
  courseId: string,
  body: string,
  headers: Record<string, string> = TEACHER,
) => fetch(`${base}${courseId}/passing-rules`, { method: "PUT", headers, body });

describe("teacher.course-passing-rules.get vectors", () => {
  it.each(GET_VECTORS.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    reply = async () => portAnswer(v);
    const base = await start();
    const got = await fetch(`${base}${v.request.params.courseId}/passing-rules`, {
      headers: v.request.headers ?? {},
    });
    await expectVector(got, v);
  });
});

describe("teacher.course-passing-rules.put vectors", () => {
  const vectors = PUT_VECTORS.filter((v) => !FRAMING.has(v.name));
  it.each(vectors.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    reply = async () => portAnswer(v);
    const base = await start();
    const got = await put(
      base,
      v.request.params.courseId!,
      v.request.rawBody ?? JSON.stringify(v.request.body),
      v.request.headers ?? {},
    );
    await expectVector(got, v);
  });
});

describe("the teacher's rules route", () => {
  it("the port reads with the token and the id in lowercase", async () => {
    reply = async () => ({ status: "read", courseId: ID, passingRules: null });
    const base = await start();
    const got = await fetch(`${base}${ID.toUpperCase()}/passing-rules`, {
      headers: { cookie: TEACHER.cookie },
    });
    expect(got.status).toBe(200);
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(calls).toEqual([["read", TOKEN, ID]]);
  });

  it("the port writes the rules exactly as given", async () => {
    const rules = {
      ...EMPTY,
      elements: [
        {
          name: "Kolokvij",
          points: 30,
          sharePercent: null,
          threshold: 15,
          thresholdUnit: "points",
          week: 8,
          date: "2026-11-20",
        },
      ],
    };
    reply = async () => ({ status: "read", courseId: ID, passingRules: null });
    const base = await start();
    const got = await put(base, ID, JSON.stringify(rules));
    expect(got.status).toBe(200);
    expect(calls).toEqual([["write", TOKEN, ID, rules]]);
  });

  it.each([
    ["a malformed id", "nije-uuid"],
    ["a uuid with a suffix", `${ID}x`],
  ])("%s is 404 and the port is not asked", async (_name, id) => {
    const base = await start();
    expect(
      (await fetch(`${base}${id}/passing-rules`, { headers: { cookie: TEACHER.cookie } })).status,
    ).toBe(404);
    expect((await put(base, id, JSON.stringify(EMPTY))).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("a cross-site read is 403 and the port is not asked", async () => {
    const base = await start();
    const got = await fetch(`${base}${ID}/passing-rules`, {
      headers: { cookie: TEACHER.cookie, "sec-fetch-site": "cross-site" },
    });
    expect(got.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("without a session the read and the write are 401 and the port is not asked", async () => {
    const base = await start();
    expect((await fetch(`${base}${ID}/passing-rules`)).status).toBe(401);
    const anonymous = Object.fromEntries(
      Object.entries(TEACHER).filter(([name]) => name !== "cookie"),
    );
    expect((await put(base, ID, JSON.stringify(EMPTY), anonymous)).status).toBe(401);
    expect(calls).toEqual([]);
  });

  const element = (patch: Record<string, unknown>) => ({
    ...EMPTY,
    elements: [
      {
        name: "Kolokvij",
        points: 30,
        sharePercent: null,
        threshold: null,
        thresholdUnit: null,
        week: null,
        date: null,
        ...patch,
      },
    ],
  });
  it.each([
    ["a missing member", { elements: [], gradeScale: [] }],
    ["an unknown member", { ...EMPTY, extra: 1 }],
    ["a share above 100", element({ sharePercent: 100.5 })],
    ["a negative share", element({ sharePercent: -1 })],
    ["points above 9999.99", element({ points: 10_000 })],
    ["a week that is not whole", element({ week: 2.5 })],
    ["week 61", element({ week: 61 })],
    ["a date not in YYYY-MM-DD", element({ date: "20.11.2026." })],
    ["an unknown unit", element({ threshold: 10, thresholdUnit: "grade" })],
    ["a threshold without its unit", element({ threshold: 10 })],
    ["a unit without its threshold", element({ thresholdUnit: "points" })],
    ["a threshold above 100 percent", element({ threshold: 100.5, thresholdUnit: "percent" })],
    ["points with three decimals", element({ points: 12.345 })],
    ["a negative minimum of a grade", { ...EMPTY, gradeScale: [{ grade: "2", minPoints: -1 }] }],
    [
      "a pass threshold of 10000 points",
      { ...EMPTY, passThreshold: 10_000, passThresholdUnit: "points" },
    ],
    ["an unknown grade", { ...EMPTY, gradeScale: [{ grade: "6", minPoints: 10 }] }],
    ["an empty condition", { ...EMPTY, signatureCondition: "" }],
    ["2001 code units of the BMP", { ...EMPTY, signatureCondition: "a".repeat(2001) }],
    // 1001 characters outside the BMP: the database counts 1001 characters, the contract 2002 units.
    ["1001 characters outside the BMP", { ...EMPTY, signatureCondition: "😀".repeat(1001) }],
    [
      "2000 characters with one outside the BMP",
      { ...EMPTY, examCondition: `${"a".repeat(1999)}😀` },
    ],
    ["a name of 101 characters outside the BMP", element({ name: "😀".repeat(101) })],
    [
      "51 elements",
      { ...EMPTY, elements: Array.from({ length: 51 }, () => element({}).elements[0]) },
    ],
    ["rules that are an array", []],
    ["rules that are null", null],
  ])("a body with %s is 422 and the port is not asked", async (_name, body) => {
    const base = await start();
    const got = await put(base, ID, JSON.stringify(body));
    expect(got.status).toBe(422);
    expect(calls).toEqual([]);
  });

  it.each([
    ["1000 characters outside the BMP", { ...EMPTY, signatureCondition: "😀".repeat(1000) }],
    ["2000 characters of the BMP", { ...EMPTY, partialValidity: "a".repeat(2000) }],
    ["a name of 100 characters outside the BMP", element({ name: "😀".repeat(100) })],
    [
      "amounts at their bounds",
      element({ points: 9999.99, sharePercent: 100, threshold: 0.01, thresholdUnit: "points" }),
    ],
    ["a share with two decimals", element({ sharePercent: 33.33 })],
  ])("a body with %s reaches the port", async (_name, body) => {
    reply = async () => ({ status: "read", courseId: ID, passingRules: null });
    const base = await start();
    expect((await put(base, ID, JSON.stringify(body))).status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it("the database's refusal of the rules is 422", async () => {
    reply = async () => ({ status: "invalid_input" });
    const base = await start();
    expect((await put(base, ID, JSON.stringify(EMPTY))).status).toBe(422);
  });

  it.each([
    ["incomplete rules", { courseId: ID, passingRules: { elements: [] } }],
    ["another course", { courseId: "abc", passingRules: null }],
  ])("an answer with %s is 503", async (_name, answer) => {
    reply = async () => ({ status: "read", ...answer });
    const base = await start();
    expect(
      (await fetch(`${base}${ID}/passing-rules`, { headers: { cookie: TEACHER.cookie } })).status,
    ).toBe(503);
    expect((await put(base, ID, JSON.stringify(EMPTY))).status).toBe(503);
  });
});
