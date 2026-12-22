// NAS-KOLEGIJ-SRV: the four course-opening routes on a real server with the real pipeline, over
// a fake port: the success and refusal vectors of each contract, what reaches the port (lower
// case ids, nothing for a body the contract refuses), the 404 of a malformed course before the
// port and 503 for an answer outside the contract or a refusal the route does not expect. The
// framing vectors (origin, size, stream) belong to the shared layers and are covered by their
// own tests. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { CourseOpenings } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createCourseOpeningRoutes } from "./index.ts";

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
const OPEN = vectors("teacher.course-openings.post");
const LIST = vectors("institution.admin-course-openings.get");
const RESOLVE = vectors("institution.admin-course-opening-resolution.post");
const HANDOVER = vectors("institution.admin-course-handover.post");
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
const C1 = "00000000-0000-4000-8000-000000281001";
const C2 = "00000000-0000-4000-8000-000000281002";
const H0 = "00000000-0000-4000-8000-0000003d4003";

let running: Running | undefined;
const calls: { fn: string; args: unknown[] }[] = [];
let answer: () => Promise<unknown> = async () => ({ status: "forbidden" });

async function start(): Promise<string> {
  const record =
    (fn: string) =>
    (...args: unknown[]) => (calls.push({ fn, args }), answer());
  const port = {
    open: record("open"),
    list: record("list"),
    resolve: record("resolve"),
    handOver: record("handOver"),
  } as unknown as CourseOpenings;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createCourseOpeningRoutes(port),
  });
  return `http://127.0.0.1:${running.port}/api/v1`;
}

afterEach(async () => {
  calls.length = 0;
  answer = async () => ({ status: "forbidden" });
  await running?.close();
  running = undefined;
});

/** The port's answer for a vector: its success body as an outcome, else its refusal. */
function answerFor(v: Vector, success: (body: Record<string, unknown>) => unknown) {
  return async () => {
    if (v.response.status < 300) return success(v.response.body);
    if (v.response.status === 503) throw new Error("izmisljena greska");
    return { status: v.code };
  };
}

async function send(url: string, v: Vector, method: string, body?: unknown) {
  const init: RequestInit = { method, headers: v.request.headers ?? {} };
  if (method !== "GET") {
    init.body =
      body === undefined
        ? (v.request.rawBody ?? JSON.stringify(v.request.body))
        : JSON.stringify(body);
  }
  return fetch(url, init);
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

describe("teacher.course-openings.post", () => {
  const BEFORE_PORT = [
    "empty-name",
    "name-with-space-at-end",
    "academic-year-form",
    "ai-policy-outside",
    "unknown-field",
    "missing-field",
    "invalid-json",
    "unsupported-media-type",
    "unauthorized",
  ];
  const SHAPED = OPEN.filter((v) => !FRAMING.has(v.name));

  it("covers every vector but the framing ones", () => {
    // AI-RAZINE-KOLEGIJ-SRV: +4, a course opened with a level and three levels the port refuses.
    expect(SHAPED).toHaveLength(18);
  });

  it.each(SHAPED.map((v) => [v.name, v] as const))("vector %s", async (name, v) => {
    answer = answerFor(v, ({ outcome, ...rest }) => ({ status: outcome, ...rest }));
    const base = await start();
    await expectVector(await send(`${base}/teacher/course-openings`, v, "POST"), v);
    expect(calls.length).toBe(BEFORE_PORT.includes(name) ? 0 : 1);
  });

  it("passes the body to the port as sent", async () => {
    const v = OPEN.find((x) => x.name === "existing-member")!;
    answer = answerFor(v, ({ outcome, ...rest }) => ({ status: outcome, ...rest }));
    const base = await start();
    await send(`${base}/teacher/course-openings`, v, "POST");
    expect(calls).toEqual([{ fn: "open", args: [expect.any(String), v.request.body] }]);
  });

  it("AI-RAZINE-KOLEGIJ-SRV: passes the level as sent; one of the wrong form is 422 before the port", async () => {
    const v = OPEN.find((x) => x.name === "created-with-level")!;
    answer = answerFor(v, ({ outcome, ...rest }) => ({ status: outcome, ...rest }));
    const base = await start();
    await expectVector(await send(`${base}/teacher/course-openings`, v, "POST"), v);
    expect(calls).toEqual([{ fn: "open", args: [expect.any(String), v.request.body] }]);
    const wrong = { ...v.request.body, aiLevelKey: "Razina" };
    const got = await send(`${base}/teacher/course-openings`, v, "POST", wrong);
    expect(got.status).toBe(422);
    expect(calls).toHaveLength(1);
  });

  it("a refusal the function never gives, or an answer outside the contract, is 503", async () => {
    const v = OPEN.find((x) => x.name === "created")!;
    for (const result of [
      { status: "not_found" },
      { status: "conflict" },
      { status: "created", ...v.response.body, enrollmentCode: "nije-kod" },
      { status: "existing", courseId: C1, name: "Kolegij", academicYear: "2026/2027" },
    ]) {
      answer = async () => result;
      const base = await start();
      expect((await send(`${base}/teacher/course-openings`, v, "POST")).status).toBe(503);
      await running?.close();
      running = undefined;
    }
  });
});

describe("institution.admin-course-openings.get", () => {
  it.each(LIST.map((v) => [v.name, v] as const))("vector %s", async (name, v) => {
    answer = answerFor(v, (body) => ({ status: "ok", ...body }));
    const base = await start();
    const query = new URLSearchParams(v.request.query ?? {}).toString();
    const url = `${base}/institution/admin/course-openings${query === "" ? "" : `?${query}`}`;
    await expectVector(await send(url, v, "GET"), v);
    expect(calls.length).toBe(["unauthorized", "query"].includes(name) ? 0 : 1);
  });

  it("asks the port for one page of 500", async () => {
    const v = LIST.find((x) => x.name === "empty")!;
    answer = answerFor(v, (body) => ({ status: "ok", ...body }));
    const base = await start();
    await send(`${base}/institution/admin/course-openings`, v, "GET");
    expect(calls).toEqual([{ fn: "list", args: [expect.any(String), 500] }]);
  });

  it("a cross-site read is 403 before the port", async () => {
    const v = LIST.find((x) => x.name === "empty")!;
    const base = await start();
    const got = await send(
      `${base}/institution/admin/course-openings`,
      {
        ...v,
        request: { headers: { ...v.request.headers, "sec-fetch-site": "cross-site" } },
      },
      "GET",
    );
    expect(got.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("a row outside the contract is 503", async () => {
    const v = LIST.find((x) => x.name === "list")!;
    const [first] = v.response.body.courses as Record<string, unknown>[];
    answer = async () => ({
      status: "ok",
      courses: [{ ...first, state: "dropped" }],
      truncated: false,
    });
    const base = await start();
    expect((await send(`${base}/institution/admin/course-openings`, v, "GET")).status).toBe(503);
  });
});

describe("institution.admin-course-opening-resolution.post", () => {
  const BEFORE_PORT = [
    "kept-with-target",
    "merged-without-target",
    "resolution-outside",
    "invalid-json",
    "unsupported-media-type",
    "unauthorized",
    "malformed-course",
  ];
  const SHAPED = RESOLVE.filter((v) => !FRAMING.has(v.name));
  const url = (base: string, courseId: string) =>
    `${base}/institution/admin/course-openings/${courseId}/resolution`;

  it("covers every vector but the framing ones", () => {
    expect(SHAPED).toHaveLength(15);
  });

  it.each(SHAPED.map((v) => [v.name, v] as const))("vector %s", async (name, v) => {
    answer = answerFor(v, (body) => ({ status: "resolved", resolution: body.resolution }));
    const base = await start();
    await expectVector(await send(url(base, v.request.params!.courseId), v, "POST"), v);
    expect(calls.length).toBe(BEFORE_PORT.includes(name) ? 0 : 1);
  });

  it("sends the ids in lower case", async () => {
    const v = RESOLVE.find((x) => x.name === "merged")!;
    answer = async () => ({ status: "resolved", resolution: "merged" });
    const base = await start();
    const got = await send(url(base, C1.toUpperCase()), v, "POST", {
      resolution: "merged",
      targetCourseId: C2.toUpperCase(),
    });
    expect(await got.json()).toEqual({ courseId: C1, resolution: "merged" });
    expect(calls).toEqual([{ fn: "resolve", args: [expect.any(String), C1, "merged", C2] }]);
  });

  it("a resolution the port did not make is 503", async () => {
    const v = RESOLVE.find((x) => x.name === "merged")!;
    answer = async () => ({ status: "resolved", resolution: "dropped" });
    const base = await start();
    expect((await send(url(base, C1), v, "POST")).status).toBe(503);
  });
});

describe("institution.admin-course-handover.post", () => {
  const BEFORE_PORT = [
    "holder-not-a-uuid",
    "expected-holder-missing",
    "expected-holder-not-a-uuid",
    "extra-field",
    "invalid-json",
    "unsupported-media-type",
    "unauthorized",
    "malformed-course",
  ];
  const SHAPED = HANDOVER.filter((v) => !FRAMING.has(v.name));
  const url = (base: string, courseId: string) =>
    `${base}/institution/admin/courses/${courseId}/handover`;

  it("covers every vector but the framing ones", () => {
    expect(SHAPED).toHaveLength(18);
  });

  it.each(SHAPED.map((v) => [v.name, v] as const))("vector %s", async (name, v) => {
    answer = answerFor(v, (body) => ({
      status: body.handedOver === true ? "handed_over" : "already_holder",
    }));
    const base = await start();
    await expectVector(await send(url(base, v.request.params!.courseId), v, "POST"), v);
    expect(calls.length).toBe(BEFORE_PORT.includes(name) ? 0 : 1);
  });

  it("sends the ids in lower case", async () => {
    const v = HANDOVER.find((x) => x.name === "handed-over")!;
    answer = async () => ({ status: "handed_over" });
    const base = await start();
    const got = await send(url(base, C1.toUpperCase()), v, "POST", {
      holderId: C2.toUpperCase(),
      expectedHolderId: H0.toUpperCase(),
    });
    expect(await got.json()).toEqual({ courseId: C1, holderId: C2, handedOver: true });
    expect(calls).toEqual([{ fn: "handOver", args: [expect.any(String), C1, C2, H0] }]);
  });

  it("sends a course without a holder as null", async () => {
    const v = HANDOVER.find((x) => x.name === "course-without-a-holder")!;
    answer = async () => ({ status: "handed_over" });
    const base = await start();
    expect((await send(url(base, C1), v, "POST")).status).toBe(200);
    expect(calls[0]!.args[3]).toBeNull();
  });

  it("an answer that is not the port's is 503", async () => {
    const v = HANDOVER.find((x) => x.name === "handed-over")!;
    for (const result of [{ status: "kept" }, { status: "resolved" }]) {
      answer = async () => result;
      const base = await start();
      expect((await send(url(base, C1), v, "POST")).status).toBe(503);
      await running?.close();
      running = undefined;
    }
  });
});
