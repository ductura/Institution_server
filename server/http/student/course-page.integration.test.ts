// KOL-SRV-MODEL: the course page of a student on a real server with the real pipeline, over a
// fake port: every vector of student.course.get (200, 401, 403, 404, 503), the port never asked
// for a malformed id or a cross-site request, the id passed lowercase, and 503 for an answer
// outside the contract. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { CoursePagePort } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createStudentCoursePageRoute } from "./index.ts";

type Vector = {
  name: string;
  request: { params: Record<string, string>; headers?: Record<string, string> };
  response: { status: number; body: Record<string, unknown> };
};
const VECTORS = (
  JSON.parse(
    readFileSync(
      new URL("../../contracts/vectors/student.course.get.json", import.meta.url),
      "utf8",
    ),
  ) as { vectors: Vector[] }
).vectors;
const ORIGIN = "https://ductura.example.invalid";
const COOKIE = "__Host-ductus_session=izmisljeni-token-kolegija-00000000000000000";
const ID = "00000000-0000-4000-8000-0000000c0001";

let running: Running | undefined;
const calls: unknown[][] = [];
let reply: () => Promise<unknown> = async () => ({ status: "not_found" });

async function start(): Promise<string> {
  const port: CoursePagePort = {
    readAsStudent: (...args: unknown[]) =>
      (calls.push(args), reply()) as ReturnType<CoursePagePort["readAsStudent"]>,
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: [createStudentCoursePageRoute(port)],
  });
  return `http://127.0.0.1:${running.port}/api/v1/student/courses/`;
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
  if (status === 404) return { status: "not_found" };
  throw new Error("izmišljen kvar baze");
}

describe("student.course.get vectors", () => {
  it.each(VECTORS.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    reply = async () => portAnswer(v);
    const base = await start();
    const got = await fetch(base + v.request.params.courseId, { headers: v.request.headers ?? {} });
    expect(got.status).toBe(v.response.status);
    const body = (await got.json()) as Record<string, unknown>;
    if (v.response.status < 300) expect(body).toEqual(v.response.body);
    else expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
  });
});

describe("the course page route", () => {
  it("the port gets the token and the id in lowercase", async () => {
    const base = await start();
    const got = await fetch(base + ID.toUpperCase(), { headers: { cookie: COOKIE } });
    expect(got.status).toBe(404);
    expect(calls).toEqual([["izmisljeni-token-kolegija-00000000000000000", ID]]);
  });

  it("a teacher, another student and another institution all read the port's one 404", async () => {
    reply = async () => ({ status: "not_found" });
    const base = await start();
    const got = await fetch(base + ID, { headers: { cookie: COOKIE } });
    expect(got.status).toBe(404);
    expect(await got.json()).toMatchObject({ code: "not_found" });
  });

  it.each([["nije-uuid"], ["00000000-0000-4000-8000-0000000c000"], ["%20"]])(
    "a malformed id %s is 404 without the port",
    async (id) => {
      const base = await start();
      expect((await fetch(base + id, { headers: { cookie: COOKIE } })).status).toBe(404);
      expect(calls).toEqual([]);
    },
  );

  it("no session is 401 without the port", async () => {
    const base = await start();
    expect((await fetch(base + ID)).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it.each([["cross-site"], ["same-site"], ["none"]])(
    "a %s read is 403 without the port",
    async (site) => {
      const base = await start();
      const got = await fetch(base + ID, { headers: { cookie: COOKIE, "sec-fetch-site": site } });
      expect(got.status).toBe(403);
      expect(calls).toEqual([]);
    },
  );

  const page = VECTORS.find((v) => v.name === "full-page")!.response.body;
  it.each([
    ["a missing passingRules", { ...page, passingRules: undefined }],
    ["ECTS of zero", { ...page, course: { ...(page.course as object), ects: 0 } }],
    [
      "an unknown semester",
      { ...page, course: { ...(page.course as object), semester: "spring" } },
    ],
    [
      "a link that is not https",
      {
        ...page,
        course: {
          ...(page.course as object),
          links: {
            syllabus: "http://primjer.invalid",
            merlin: null,
            studomat: null,
            examTerms: null,
          },
        },
      },
    ],
    ["another field in the course", { ...page, course: { ...(page.course as object), extra: 1 } }],
  ])("an answer with %s is 503, never sent", async (_name, answer) => {
    reply = async () => ({ status: "read", ...answer });
    const base = await start();
    const got = await fetch(base + ID, { headers: { cookie: COOKIE } });
    expect(got.status).toBe(503);
  });

  it("a thrown port is 503", async () => {
    reply = async () => {
      throw new Error("izmišljen kvar baze");
    };
    const base = await start();
    expect((await fetch(base + ID, { headers: { cookie: COOKIE } })).status).toBe(503);
  });
});
