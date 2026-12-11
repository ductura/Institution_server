// NF-A-NOVA-GODINA-SRV: the two routes of opening an academic year on a real server with the real
// pipeline, over a fake port: the success and refusal vectors of each contract (200, 401, 403,
// 404, 409, 422, 503), what reaches the port (the year and the lowercase ids; nothing for a body
// the contract refuses or the same course twice) and 503 for an answer outside the contract or a
// refusal the route does not expect. The framing
// vectors (origin, size, stream) belong to the shared layers and are covered by their own tests.
// All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { AdminYearOpenings } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createYearOpeningRoutes } from "./index.ts";

type Vector = {
  name: string;
  code?: string;
  request: {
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
const PREVIEW = vectors("institution.admin-year-opening-preview.post");
const OPEN = vectors("institution.admin-year-openings.post");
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
const ORIGIN = "https://ductura.example.invalid";
const A = "00000000-0000-4000-8000-000000510101";
const B = "00000000-0000-4000-8000-000000510103";
/** The port's statuses for the codes of the contract. */
const STATUS_OF: ReadonlyMap<string, string> = new Map([
  ["unauthorized", "unauthenticated"],
  ["forbidden", "forbidden"],
  ["not_found", "not_found"],
  ["conflict", "conflict"],
  ["invalid_input", "invalid"],
]);

let running: Running | undefined;
const calls: { fn: string; args: unknown[] }[] = [];
let answer: () => Promise<unknown> = async () => ({ status: "forbidden" });

async function start(): Promise<string> {
  const record =
    (fn: string) =>
    (...args: unknown[]) => (calls.push({ fn, args }), answer());
  const port = {
    previewYearOpening: record("preview"),
    openYear: record("open"),
  } as unknown as AdminYearOpenings;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createYearOpeningRoutes(port),
  });
  return `http://127.0.0.1:${running.port}/api/v1/institution/admin/year-openings`;
}

afterEach(async () => {
  calls.length = 0;
  answer = async () => ({ status: "forbidden" });
  await running?.close();
  running = undefined;
});

/** The port's answer for a vector: its success body as the outcome, else its refusal. */
function answerFor(v: Vector, success: (body: Record<string, unknown>) => unknown) {
  return async () => {
    if (v.response.status < 300) return success(v.response.body);
    if (v.response.status === 503) throw new Error("izmisljena greska");
    return { status: STATUS_OF.get(v.code ?? "") };
  };
}
const previewOf = (body: Record<string, unknown>) => ({ status: "ok", preview: body });
const openedOf = (body: Record<string, unknown>) => ({
  status: "opened",
  courses: body["courses"],
});

async function send(url: string, v: Vector, body?: unknown) {
  return fetch(url, {
    method: "POST",
    headers: v.request.headers ?? {},
    body:
      body === undefined
        ? (v.request.rawBody ?? JSON.stringify(v.request.body))
        : JSON.stringify(body),
  });
}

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

describe("institution.admin-year-opening-preview.post", () => {
  // A year of two years has the contract's form; the database refuses it (ZD422).
  const BEFORE_PORT = [
    "year-form",
    "unknown-field",
    "invalid-json",
    "unsupported-media-type",
    "unauthorized",
  ];
  const SHAPED = PREVIEW.filter((v) => !FRAMING.has(v.name));

  it("covers every vector but the framing ones", () => {
    expect(SHAPED.map((v) => v.response.status).sort()).toEqual([
      200, 200, 400, 401, 403, 415, 422, 422, 422, 422, 503,
    ]);
  });

  it.each(SHAPED.map((v) => [v.name, v] as const))("vector %s", async (name, v) => {
    const base = await start();
    answer = answerFor(v, previewOf);
    await expectVector(await send(`${base}/preview`, v), v);
    expect(calls.length).toBe(BEFORE_PORT.includes(name) ? 0 : 1);
  });

  it("passes the year to the port", async () => {
    const base = await start();
    answer = answerFor(PREVIEW[0]!, previewOf);
    await send(`${base}/preview`, PREVIEW[0]!);
    expect(calls).toEqual([{ fn: "preview", args: [expect.any(String), "2027/2028"] }]);
  });

  it("a refusal the preview never gives, or a preview outside the contract, is 503", async () => {
    const base = await start();
    const v = PREVIEW[0]!;
    for (const outcome of [
      { status: "not_found" },
      { status: "conflict" },
      previewOf({ ...v.response.body, students: [] }),
      previewOf({ ...v.response.body, sourceYear: "2026" }),
    ]) {
      answer = async () => outcome;
      const got = await send(`${base}/preview`, v);
      expect(got.status).toBe(503);
      expect(((await got.json()) as { code: string }).code).toBe("unavailable");
    }
  });
});

describe("institution.admin-year-openings.post", () => {
  const BEFORE_PORT = [
    "no-course",
    "same-course-twice",
    "malformed-id",
    "invalid-json",
    "unsupported-media-type",
    "unauthorized",
  ];
  const SHAPED = OPEN.filter((v) => !FRAMING.has(v.name));

  it("covers every vector but the framing ones", () => {
    expect(SHAPED.map((v) => v.response.status).sort()).toEqual([
      200, 200, 400, 401, 403, 404, 409, 409, 415, 422, 422, 422, 422, 503,
    ]);
  });

  it.each(SHAPED.map((v) => [v.name, v] as const))("vector %s", async (name, v) => {
    const base = await start();
    answer = answerFor(v, openedOf);
    await expectVector(await send(base, v), v);
    expect(calls.length).toBe(BEFORE_PORT.includes(name) ? 0 : 1);
  });

  it("sends the ids in lower case, as chosen", async () => {
    const base = await start();
    const v = OPEN[0]!;
    answer = answerFor(v, openedOf);
    const got = await send(base, v, {
      academicYear: "2027/2028",
      sourceCourseIds: [B, A.toUpperCase()],
    });
    expect(got.status).toBe(200);
    expect(calls).toEqual([{ fn: "open", args: [expect.any(String), "2027/2028", [B, A]] }]);
  });

  it("the same course in another case twice is 422 before the port", async () => {
    const base = await start();
    const got = await send(base, OPEN[0]!, {
      academicYear: "2027/2028",
      sourceCourseIds: [A, A.toUpperCase()],
    });
    expect(got.status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("an unexpected outcome or courses outside the contract are 503", async () => {
    const base = await start();
    const v = OPEN[0]!;
    for (const outcome of [
      { status: "teapot" },
      { status: "opened", courses: [{ sourceCourseId: A, courseId: "nije-id" }] },
      { status: "opened", courses: null },
    ]) {
      answer = async () => outcome;
      const got = await send(base, v);
      expect(got.status).toBe(503);
    }
  });
});
