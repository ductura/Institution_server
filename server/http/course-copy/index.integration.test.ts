// POST /api/v1/teacher/courses/{courseId}/assignments-copy (FUN-KOPIJA-SRV) on a real server with
// the real pipeline, over a fake port: the success and refusal vectors of the contract, the 404 of
// a malformed course before the port, the ids sent in lower case and 503 for an answer the
// contract does not accept. The framing vectors (origin, size, stream) belong to the shared layers
// and are covered by their own tests. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { CourseCopy } from "../../database/index.ts";
import {
  createDatabases,
  createLayers,
  type Running,
  startServer,
  type TeachingRecord,
} from "../index.ts";

import { createCourseCopyRoute } from "./index.ts";

type Vector = {
  name: string;
  code?: string;
  request: {
    params: { courseId: string };
    headers?: Record<string, string>;
    body?: Record<string, unknown>;
    rawBody?: string;
  };
  response: { status: number; body: Record<string, unknown> };
};
const VECTORS = (
  JSON.parse(
    readFileSync(
      new URL("../../contracts/vectors/teacher.course-assignments-copy.post.json", import.meta.url),
      "utf8",
    ),
  ) as { vectors: Vector[] }
).vectors;
const ORIGIN = "https://ductura.example.invalid";
const B1 = "00000000-0000-4000-8000-0000000000b1";
const COPY = VECTORS.find((v) => v.name === "copy")!;

let running: Running | undefined;
const calls: unknown[][] = [];
// KONZ-NASTAVA-SRV: what the route handed the action record (action, kind, subjects).
const recorded: unknown[][] = [];
const recordTeaching: TeachingRecord = (...args) => {
  recorded.push(args.slice(2));
};
let copy: () => Promise<unknown> = async () => ({ status: "not_found" });

async function start(): Promise<string> {
  const port = {
    copy: (...args: unknown[]) => (calls.push(args), copy()),
  } as unknown as CourseCopy;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: [createCourseCopyRoute(port, recordTeaching)],
  });
  return `http://127.0.0.1:${running.port}/api/v1/teacher/courses`;
}

afterEach(async () => {
  calls.length = 0;
  recorded.length = 0;
  copy = async () => ({ status: "not_found" });
  await running?.close();
  running = undefined;
});

async function post(base: string, courseId: string, v: Vector, body?: unknown) {
  return fetch(`${base}/${courseId}/assignments-copy`, {
    method: "POST",
    headers: v.request.headers ?? {},
    body:
      body === undefined
        ? (v.request.rawBody ?? JSON.stringify(v.request.body))
        : JSON.stringify(body),
  });
}

describe("teacher.course-assignments-copy.post", () => {
  // The port answers what the vector says; a body the contract refuses never reaches it.
  const BEFORE_PORT = ["shift-too-long", "shift-not-whole", "without-target", "unknown-field"];
  const SHAPED = VECTORS.filter((v) =>
    [
      "copy",
      "copy-without-shift",
      "copy-of-empty-course",
      "same-course",
      "too-many-assignments",
      ...BEFORE_PORT,
      "not-found",
      "target-not-taught",
      "conflict",
      "unauthorized",
      "unavailable",
      "invalid-json",
      "unsupported-media-type",
    ].includes(v.name),
  );

  it("covers every vector it names", () => {
    expect(SHAPED).toHaveLength(16);
  });

  it.each(SHAPED.map((v) => [v.name, v] as const))("vector %s", async (name, v) => {
    copy = async () => {
      if (v.response.status === 201) return { status: "copied", copies: v.response.body.copies };
      if (v.response.status === 503) throw new Error("izmisljena greska");
      if (v.code === "invalid_input") return { status: "invalid_input" };
      if (v.code === "conflict") return { status: "conflict" };
      return { status: "not_found" };
    };
    const base = await start();
    const got = await post(base, v.request.params.courseId, v);
    expect(got.status).toBe(v.response.status);
    const body = (await got.json()) as Record<string, unknown>;
    if (v.response.status < 300) {
      expect(body).toEqual(v.response.body);
      expect(got.headers.get("cache-control")).toBe("no-store");
      // Each copy is a new assignment: one assignment_created per new id, none for no copy.
      const ids = (v.response.body.copies as { id: string }[]).map(({ id }) => id);
      expect(recorded).toEqual(ids.length > 0 ? [["assignment_created", "assignment", ids]] : []);
    } else {
      expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
      expect(recorded).toEqual([]);
    }
    if (BEFORE_PORT.includes(name) || v.response.status === 415 || v.response.status === 400) {
      expect(calls).toEqual([]);
    }
  });

  it("sends the ids in lower case with the shift", async () => {
    const base = await start();
    const body = COPY.request.body!;
    await post(base, B1.toUpperCase(), COPY, {
      requestKey: String(body.requestKey).toUpperCase(),
      targetCourseId: String(body.targetCourseId).toUpperCase(),
      shiftDays: 364,
    });
    expect(calls).toEqual([
      [
        expect.any(String),
        {
          sourceCourseId: B1,
          targetCourseId: body.targetCourseId,
          requestKey: body.requestKey,
          shiftDays: 364,
        },
      ],
    ]);
  });

  it("answers a malformed course id 404 before the port", async () => {
    const base = await start();
    const got = await post(base, "nije-uuid", COPY);
    expect(got.status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("refuses a negative shift or a string shift before the port", async () => {
    const base = await start();
    for (const shiftDays of [-1, "7", null]) {
      const got = await post(base, B1, COPY, { ...COPY.request.body, shiftDays });
      expect(got.status).toBe(422);
    }
    expect(calls).toEqual([]);
  });

  it("an unauthenticated port answer reads 401", async () => {
    copy = async () => ({ status: "unauthorized" });
    const base = await start();
    expect((await post(base, B1, COPY)).status).toBe(401);
  });

  it("an answer outside the contract is 503", async () => {
    for (const copies of [
      [{ sourceId: B1, id: "nije-uuid" }],
      Array.from({ length: 101 }, () => ({ sourceId: B1, id: B1 })),
    ]) {
      copy = async () => ({ status: "copied", copies });
      const base = await start();
      expect((await post(base, B1, COPY)).status).toBe(503);
      await running?.close();
      running = undefined;
    }
  });
});
