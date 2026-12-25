// FAK-15-SRV: the two course-unit routes on a real server with the real pipeline, over a fake port:
// the success and refusal vectors of each contract, what reaches the port (a lower case id, nothing
// for a body or a query the contract refuses) and 503 for an answer outside the contract. The
// framing vectors (origin, size, stream) belong to the shared layers and are covered by their own
// tests. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { CourseUnits } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createCourseUnitRoutes } from "./index.ts";

type Vector = {
  name: string;
  code?: string;
  request: {
    params?: { courseId: string };
    query?: Record<string, string>;
    headers?: Record<string, string>;
    body?: Record<string, unknown>;
    rawBody?: string;
  };
  response: { status: number; body: Record<string, unknown> };
};
const vectors = (route: string) =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${route}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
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
const LIST = vectors("institution.admin-course-units.get");
const SET = vectors("institution.admin-course-unit.put").filter((v) => !FRAMING.has(v.name));
const C1 = "00000000-0000-4000-8000-0000004940a1";

let running: Running | undefined;
const calls: unknown[][] = [];
let answer: () => Promise<unknown> = async () => ({ status: "forbidden" });

async function start(): Promise<string> {
  const record =
    (fn: string) =>
    (_token: string, ...args: unknown[]) => (calls.push([fn, ...args]), answer());
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: createCourseUnitRoutes({
      list: record("list"),
      set: record("set"),
    } as unknown as CourseUnits),
  });
  return `http://127.0.0.1:${running.port}/api/v1/institution/admin`;
}

afterEach(async () => {
  calls.length = 0;
  answer = async () => ({ status: "forbidden" });
  await running?.close();
  running = undefined;
});

/** The port's answer for a vector: its success, else its refusal. */
const answerFor = (v: Vector, success: unknown) => async () => {
  if (v.response.status === 503) throw new Error("izmisljena greska");
  return v.response.status < 300 ? success : { status: v.code };
};

async function expectVector(got: Response, v: Vector) {
  expect(got.status).toBe(v.response.status);
  const body = (await got.json()) as Record<string, unknown>;
  if (v.response.status < 300) {
    expect(body).toEqual(v.response.body);
    expect(got.headers.get("cache-control")).toBe("no-store");
  } else {
    expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
  }
}

describe("institution.admin-course-units.get", () => {
  const read = (base: string, v: Vector, query = String(new URLSearchParams(v.request.query))) =>
    fetch(`${base}/course-units?${query}`, { headers: v.request.headers ?? {} });

  it.each(LIST.map((v) => [v.name, v] as const))("vector %s", async (name, v) => {
    answer = answerFor(v, { status: "ok", ...v.response.body });
    await expectVector(await read(await start(), v), v);
    expect(calls).toEqual(name === "unauthorized" ? [] : [["list", v.request.query!.academicYear]]);
  });

  it.each([
    "",
    "academicYear=2026",
    "academicYear=2026/2027&academicYear=2026/2027",
    "academicYear=2026/2027&page=1",
    "godina=2026/2027",
  ])("the query '%s' is 422 before the port", async (query) => {
    expect((await read(await start(), LIST[0]!, query)).status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("a cross-site read is 403 before the port", async () => {
    const headers = { ...LIST[0]!.request.headers, "sec-fetch-site": "cross-site" };
    const got = await fetch(`${await start()}/course-units?academicYear=2026/2027`, { headers });
    expect(got.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("an answer outside the contract is 503", async () => {
    const v = LIST[0]!;
    answer = async () => ({ status: "ok", ...v.response.body, units: [{ unitId: "Alfa" }] });
    expect((await read(await start(), v)).status).toBe(503);
  });
});

describe("institution.admin-course-unit.put", () => {
  const BEFORE_PORT = [
    "undecided",
    "unit-and-the-university",
    "unit-malformed",
    "run-by-university-missing",
    "extra-field",
    "invalid-json",
    "unsupported-media-type",
    "unauthorized",
    "malformed-course",
  ];
  const put = (base: string, v: Vector, courseId = v.request.params!.courseId) =>
    fetch(`${base}/courses/${courseId}/unit`, {
      method: "PUT",
      headers: v.request.headers ?? {},
      body: v.request.rawBody ?? JSON.stringify(v.request.body),
    });

  it("covers every vector but the framing ones", () => {
    expect(SET).toHaveLength(17);
  });

  it.each(SET.map((v) => [v.name, v] as const))("vector %s", async (name, v) => {
    answer = answerFor(v, { status: "written" });
    await expectVector(await put(await start(), v), v);
    expect(calls.length).toBe(BEFORE_PORT.includes(name) ? 0 : 1);
  });

  it("sends the id in lower case, the unit and the university", async () => {
    answer = async () => ({ status: "written" });
    const base = await start();
    const got = await put(
      base,
      SET.find((v) => v.name === "unit-set")!,
      C1.toUpperCase(),
    );
    expect(await got.json()).toEqual({ courseId: C1, unitId: "alfa-test", runByUniversity: false });
    await put(
      base,
      SET.find((v) => v.name === "run-by-the-university")!,
      C1,
    );
    expect(calls).toEqual([
      ["set", C1, "alfa-test", false],
      ["set", C1, null, true],
    ]);
  });
});
