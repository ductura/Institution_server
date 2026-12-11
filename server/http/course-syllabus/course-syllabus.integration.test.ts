// KOL-SILABUS-SRV: the syllabus routes on a real server with the real pipeline, over a fake port:
// every vector of the three routes (200, 401, 403, 404, 422, 503; the framing vectors of the PUT
// belong to the shared layers), a body outside the contract refused before the port, the port never
// asked for a malformed id or a cross-site read, and 503 for an answer outside the contract. All
// values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { CourseSyllabusPort } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createCourseSyllabusRoutes } from "./index.ts";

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
const STUDENT_VECTORS = vectorsOf("student.course-syllabus.get");
const TEACHER_VECTORS = vectorsOf("teacher.course-syllabus.get");
const PUT_VECTORS = vectorsOf("teacher.course-syllabus.put");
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
const EMPTY = { summary: null, outcomes: [], units: [], gradingNote: null };
const unit = (patch: Record<string, unknown>) => ({
  title: "Uvod",
  week: null,
  hours: null,
  description: null,
  ...patch,
});

let running: Running | undefined;
const calls: unknown[][] = [];
let reply: () => Promise<unknown> = async () => ({ status: "not_found" });

async function start(): Promise<string> {
  const record =
    (name: string) =>
    (...args: unknown[]) =>
      (calls.push([name, ...args]), reply()) as never;
  const port: CourseSyllabusPort = {
    readAsStudent: record("student"),
    readAsTeacher: record("teacher"),
    write: record("write"),
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createCourseSyllabusRoutes(port),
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

const put = (base: string, id: string, body: string, headers: Record<string, string> = TEACHER) =>
  fetch(`${base}/teacher/courses/${id}/syllabus`, { method: "PUT", headers, body });

describe.each([
  ["student", "student.course-syllabus.get", STUDENT_VECTORS],
  ["teacher", "teacher.course-syllabus.get", TEACHER_VECTORS],
] as const)("%s syllabus read vectors", (who, _id, vectors) => {
  it.each(vectors.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    reply = async () => portAnswer(v);
    const base = await start();
    const got = await fetch(`${base}/${who}/courses/${v.request.params.courseId}/syllabus`, {
      headers: v.request.headers ?? {},
    });
    await expectVector(got, v);
  });
});

describe("teacher.course-syllabus.put vectors", () => {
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

describe("the syllabus routes", () => {
  it("each read asks its own port method with the token and the id in lowercase", async () => {
    reply = async () => ({ status: "read", courseId: ID, syllabus: null });
    const base = await start();
    for (const who of ["student", "teacher"]) {
      const got = await fetch(`${base}/${who}/courses/${ID.toUpperCase()}/syllabus`, {
        headers: { cookie: TEACHER.cookie },
      });
      expect(got.status).toBe(200);
      expect(got.headers.get("cache-control")).toBe("no-store");
    }
    expect(calls).toEqual([
      ["student", TOKEN, ID],
      ["teacher", TOKEN, ID],
    ]);
  });

  it("the port writes the syllabus exactly as given", async () => {
    const syllabus = {
      ...EMPTY,
      summary: "Izmišljeni sažetak.",
      units: [unit({ week: 3, hours: 1.5 })],
    };
    reply = async () => ({ status: "read", courseId: ID, syllabus: null });
    const base = await start();
    expect((await put(base, ID, JSON.stringify(syllabus))).status).toBe(200);
    expect(calls).toEqual([["write", TOKEN, ID, syllabus]]);
  });

  it.each([["nije-uuid"], [`${ID}x`]])(
    "malformed id %s is 404 and the port is not asked",
    async (id) => {
      const base = await start();
      for (const who of ["student", "teacher"]) {
        expect(
          (
            await fetch(`${base}/${who}/courses/${id}/syllabus`, {
              headers: { cookie: TEACHER.cookie },
            })
          ).status,
        ).toBe(404);
      }
      expect((await put(base, id, JSON.stringify(EMPTY))).status).toBe(404);
      expect(calls).toEqual([]);
    },
  );

  it("a cross-site read is 403 and without a session 401, the port not asked", async () => {
    const base = await start();
    const site = await fetch(`${base}/student/courses/${ID}/syllabus`, {
      headers: { cookie: TEACHER.cookie, "sec-fetch-site": "cross-site" },
    });
    expect(site.status).toBe(403);
    expect((await fetch(`${base}/teacher/courses/${ID}/syllabus`)).status).toBe(401);
    const anonymous = Object.fromEntries(Object.entries(TEACHER).filter(([n]) => n !== "cookie"));
    expect((await put(base, ID, JSON.stringify(EMPTY), anonymous)).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it.each([
    ["a missing member", { summary: null, outcomes: [], units: [] }],
    ["an unknown member", { ...EMPTY, extra: 1 }],
    ["an empty outcome", { ...EMPTY, outcomes: [""] }],
    ["an outcome of 501 units", { ...EMPTY, outcomes: ["a".repeat(501)] }],
    ["251 outcome characters outside the BMP", { ...EMPTY, outcomes: ["😀".repeat(251)] }],
    ["31 outcomes", { ...EMPTY, outcomes: Array.from({ length: 31 }, () => "Ishod") }],
    ["61 units", { ...EMPTY, units: Array.from({ length: 61 }, () => unit({})) }],
    ["a unit without a title", { ...EMPTY, units: [unit({ title: null })] }],
    ["week 0", { ...EMPTY, units: [unit({ week: 0 })] }],
    ["week 61", { ...EMPTY, units: [unit({ week: 61 })] }],
    ["a week that is not whole", { ...EMPTY, units: [unit({ week: 2.5 })] }],
    ["hours 2001", { ...EMPTY, units: [unit({ hours: 2001 })] }],
    ["negative hours", { ...EMPTY, units: [unit({ hours: -1 })] }],
    ["hours with three decimals", { ...EMPTY, units: [unit({ hours: 1.234 })] }],
    ["a summary of 2001 units", { ...EMPTY, summary: "a".repeat(2001) }],
    ["a unit with an extra member", { ...EMPTY, units: [{ ...unit({}), x: 1 }] }],
    ["a syllabus that is an array", []],
    ["a syllabus that is null", null],
  ])("a body with %s is 422 and the port is not asked", async (_name, body) => {
    const base = await start();
    expect((await put(base, ID, JSON.stringify(body))).status).toBe(422);
    expect(calls).toEqual([]);
  });

  it.each([
    ["250 characters outside the BMP in an outcome", { ...EMPTY, outcomes: ["😀".repeat(250)] }],
    ["a summary of 2000 characters", { ...EMPTY, summary: "a".repeat(2000) }],
    ["hours at their bounds", { ...EMPTY, units: [unit({ hours: 2000 }), unit({ hours: 0.01 })] }],
    [
      "30 outcomes and 60 units",
      {
        ...EMPTY,
        outcomes: Array.from({ length: 30 }, () => "Ishod"),
        units: Array.from({ length: 60 }, () => unit({})),
      },
    ],
  ])("a body with %s reaches the port", async (_name, body) => {
    reply = async () => ({ status: "read", courseId: ID, syllabus: null });
    const base = await start();
    expect((await put(base, ID, JSON.stringify(body))).status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it("the database's refusal of the syllabus is 422", async () => {
    reply = async () => ({ status: "invalid_input" });
    const base = await start();
    expect((await put(base, ID, JSON.stringify(EMPTY))).status).toBe(422);
  });

  it.each([
    ["an incomplete syllabus", { courseId: ID, syllabus: { summary: null } }],
    ["another course id", { courseId: "abc", syllabus: null }],
  ])("an answer with %s is 503", async (_name, answer) => {
    reply = async () => ({ status: "read", ...answer });
    const base = await start();
    expect(
      (
        await fetch(`${base}/student/courses/${ID}/syllabus`, {
          headers: { cookie: TEACHER.cookie },
        })
      ).status,
    ).toBe(503);
    expect((await put(base, ID, JSON.stringify(EMPTY))).status).toBe(503);
  });
});
