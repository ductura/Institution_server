// The rhythm of typing (PIL-P1-RITAM-SRV, P-1 rule 4) on a real server with the
// real pipeline, over a fake port: the success and refusal vectors of the
// contracts, a body with a key refused before the port, the port never asked
// for a malformed id, and 503 for an answer that holds a key or a derived
// speed. The framing vectors (origin, size, stream) belong to the shared layers
// and are covered by their own tests. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { SECOND_FACTOR_VECTOR } from "../../contracts/index.ts";
import type { InputRhythm } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createInputRhythmRoutes } from "./index.ts";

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
const vectorsOf = (id: string): Vector[] =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors.filter((v) => v.name !== SECOND_FACTOR_VECTOR);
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
const ROUTES = [
  {
    id: "work.input-rhythm.post",
    method: "POST",
    call: "record",
    path: (p: Record<string, string>) => `/works/${p.documentId}/input-rhythm`,
  },
  {
    id: "work.input-rhythm.get",
    method: "GET",
    call: "read",
    path: (p: Record<string, string>) => `/works/${p.documentId}/input-rhythm`,
  },
  {
    id: "work.input-rhythm.delete",
    method: "DELETE",
    call: "state",
    path: (p: Record<string, string>) => `/works/${p.documentId}/input-rhythm`,
  },
  {
    id: "work.input-rhythm-setting.get",
    method: "GET",
    call: "state",
    path: (p: Record<string, string>) => `/works/${p.documentId}/input-rhythm/setting`,
  },
  {
    id: "teacher.input-rhythm.get",
    method: "GET",
    call: "readEnabled",
    path: (p: Record<string, string>) => `/teacher/assignments/${p.assignmentId}/input-rhythm`,
  },
  {
    id: "teacher.input-rhythm.put",
    method: "PUT",
    call: "setEnabled",
    path: (p: Record<string, string>) => `/teacher/assignments/${p.assignmentId}/input-rhythm`,
  },
  {
    id: "teacher.input-rhythm.delete",
    method: "DELETE",
    call: "clearEnabled",
    path: (p: Record<string, string>) => `/teacher/assignments/${p.assignmentId}/input-rhythm`,
  },
  {
    id: "teacher.course-input-rhythm.get",
    method: "GET",
    call: "readCourseEnabled",
    path: (p: Record<string, string>) => `/teacher/courses/${p.courseId}/input-rhythm`,
  },
  {
    id: "teacher.course-input-rhythm.put",
    method: "PUT",
    call: "setCourseEnabled",
    path: (p: Record<string, string>) => `/teacher/courses/${p.courseId}/input-rhythm`,
  },
] as const;

let running: Running | undefined;
const calls: unknown[][] = [];
let reply: () => Promise<unknown> = async () => ({ status: "not_found" });

async function start(): Promise<string> {
  const port = Object.fromEntries(
    ROUTES.map((route) => route.call).map((name) => [
      name,
      (...args: unknown[]) => (calls.push([name, ...args]), reply()),
    ]),
  ) as unknown as InputRhythm;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createInputRhythmRoutes(port),
  });
  return `http://127.0.0.1:${running.port}/api/v1`;
}

afterEach(async () => {
  calls.length = 0;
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

function portAnswer(v: Vector): unknown {
  const { status, body } = v.response;
  // The port names the level "faculty"; the answer says offByFaculty in place of a source.
  if (status === 200 && body.offByFaculty === true) {
    const { enabled, changedBy, changedAt } = body;
    return { status: "ok", enabled, source: "faculty", changedBy, changedAt };
  }
  if (status === 200) return { status: "ok", ...body };
  if (status === 401) return { status: "unauthenticated" };
  if (status === 404) return { status: "not_found" };
  if (status === 422) return { status: "invalid" };
  return { status: "unavailable" };
}

// D-338: the published success of the student's deletion is no longer answered; its own test is below.
const NO_LONGER = new Set(["deleted", "nothing"]);

describe.each(ROUTES.map((r) => [r.id, r] as const))("%s", (id, route) => {
  const vectors = vectorsOf(id).filter(
    (v) => !FRAMING.has(v.name) && !(id === "work.input-rhythm.delete" && NO_LONGER.has(v.name)),
  );
  it.each(vectors.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    reply = async () => portAnswer(v);
    const base = await start();
    const got = await send(base, route.method, route.path(v.request.params), v.request);
    expect(got.status).toBe(v.response.status);
    const body = (await got.json()) as Record<string, unknown>;
    if (v.response.status < 300) expect(body).toEqual(v.response.body);
    else expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
  });
});

describe("the student does not delete the recorded rhythm (D-338)", () => {
  it.each([true, false])(
    "the owner gets 404 and only the access is read, on: %s",
    async (enabled) => {
      reply = async () => ({
        status: "ok",
        enabled,
        source: "default",
        changedBy: null,
        changedAt: null,
      });
      const deletion = vectorsOf("work.input-rhythm.delete").find((v) => v.name === "deleted")!;
      const path = `/works/${deletion.request.params.documentId}/input-rhythm`;
      const got = await send(await start(), "DELETE", path, deletion.request);
      expect(got.status).toBe(404);
      expect(await got.json()).toMatchObject({ error: "not_found" });
      expect(calls.map(([name]) => name)).toEqual(["state"]);
    },
  );
});

describe("no key and no derived measure leaves the server", () => {
  const student = {
    cookie: "__Host-ductus_session=izmisljeni-token-rada-000000000000000000001",
    origin: ORIGIN,
    "sec-fetch-site": "same-origin",
    "content-type": "application/json",
  };
  const burst = {
    id: "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c51",
    gapsMs: [120],
    recordedAt: "2026-11-22T10:00:00.000Z",
  };

  it.each([
    ["a key in the burst", { status: "ok", bursts: [{ ...burst, key: "a" }] }],
    ["a key code in the burst", { status: "ok", bursts: [{ ...burst, keyCode: 65 }] }],
    ["a speed in the burst", { status: "ok", bursts: [{ ...burst, speedWpm: 41 }] }],
    ["a gap with a fraction", { status: "ok", bursts: [{ ...burst, gapsMs: [12.5] }] }],
  ])("%s is 503, never sent", async (_name, answer) => {
    reply = async () => answer;
    const base = await start();
    const got = await fetch(`${base}/works/izmisljeni-rad-0001/input-rhythm`, { headers: student });
    expect(got.status).toBe(503);
    const text = await got.text();
    expect(text).not.toMatch(/"key|speed|wpm/i);
  });

  it.each([
    ["a key", { gapsMs: [120], key: "a" }],
    ["a key code", { gapsMs: [120], keyCode: 65 }],
    ["131 gaps", { gapsMs: Array(131).fill(9) }],
    ["no gaps", { gapsMs: [] }],
    ["a negative gap", { gapsMs: [-1] }],
    ["a gap over an hour", { gapsMs: [3_600_001] }],
    ["a gap with a fraction", { gapsMs: [1.5] }],
  ])("a body with %s is 422 and the port is not asked", async (_name, body) => {
    const base = await start();
    const got = await fetch(`${base}/works/izmisljeni-rad-0001/input-rhythm`, {
      method: "POST",
      headers: student,
      body: JSON.stringify(body),
    });
    expect(got.status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("the switched-off recording answers that nothing was saved", async () => {
    reply = async () => ({ status: "ok", recorded: false });
    const base = await start();
    const got = await fetch(`${base}/works/izmisljeni-rad-0001/input-rhythm`, {
      method: "POST",
      headers: student,
      body: JSON.stringify({ gapsMs: [120, 80] }),
    });
    expect(await got.json()).toEqual({ recorded: false });
    expect(calls).toEqual([
      [
        "record",
        "izmisljeni-token-rada-000000000000000000001",
        "izmisljeni-rad-0001",
        [120, 80],
        undefined,
      ],
    ]);
  });

  it("a student's switch is a 404 like any other refusal, and a malformed id never reaches the port", async () => {
    reply = async () => ({ status: "not_found" });
    const base = await start();
    const put = (assignment: string) =>
      fetch(`${base}/teacher/assignments/${assignment}/input-rhythm`, {
        method: "PUT",
        headers: student,
        body: JSON.stringify({ enabled: false }),
      });
    expect((await put("0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d")).status).toBe(404);
    expect(calls).toHaveLength(1);
    expect((await put("nije-uuid")).status).toBe(404);
    expect(calls).toHaveLength(1);
  });

  it("the course's switch reaches the port with the course and a malformed course never does", async () => {
    reply = async () => ({ status: "not_found" });
    const base = await start();
    const put = (course: string) =>
      fetch(`${base}/teacher/courses/${course}/input-rhythm`, {
        method: "PUT",
        headers: student,
        body: JSON.stringify({ enabled: false }),
      });
    expect((await put("1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e")).status).toBe(404);
    expect(calls).toEqual([
      [
        "setCourseEnabled",
        "izmisljeni-token-rada-000000000000000000001",
        "1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e",
        false,
      ],
    ]);
    expect((await put("nije-uuid")).status).toBe(404);
    expect(calls).toHaveLength(1);
  });

  it("a state without a valid source is 503, never sent", async () => {
    reply = async () => ({
      status: "ok",
      enabled: false,
      source: "student",
      changedBy: null,
      changedAt: null,
    });
    const base = await start();
    const got = await fetch(`${base}/works/izmisljeni-rad-0001/input-rhythm/setting`, {
      headers: student,
    });
    expect(got.status).toBe(503);
  });
});

describe("ARH-S9b: the request key", () => {
  const headers = {
    cookie: "__Host-ductus_session=izmisljeni-token-rada-000000000000000000001",
    origin: ORIGIN,
    "sec-fetch-site": "same-origin",
    "content-type": "application/json",
  };
  const KEY = "0F0F0F0F-0000-4000-8000-0000000000AB";
  const record = (base: string, requestKey: string) =>
    send(base, "POST", "/works/rad-1/input-rhythm", {
      params: {},
      headers,
      body: { gapsMs: [120], requestKey },
    });

  it("reaches the port in lower case and a malformed one never does", async () => {
    reply = async () => ({ status: "ok", recorded: true });
    const base = await start();
    expect((await record(base, KEY)).status).toBe(200);
    expect(calls).toEqual([
      ["record", "izmisljeni-token-rada-000000000000000000001", "rad-1", [120], KEY.toLowerCase()],
    ]);
    expect((await record(base, "nije-uuid")).status).toBe(422);
    expect(calls).toHaveLength(1);
  });
});
