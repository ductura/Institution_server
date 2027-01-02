// OC-9 and OC-45: the four points-rule routes on a real server with the real pipeline,
// over a fake port: the vectors of the contracts, a malformed id read as 404 and 503 for
// an answer outside the contract. The framing vectors belong to the shared layers and
// are covered by their own tests. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { SECOND_FACTOR_VECTOR } from "../../contracts/index.ts";
import type { PointsRulePort } from "../../database/index.ts";
import {
  createDatabases,
  createLayers,
  type Running,
  startServer,
  type TeachingRecord,
} from "../index.ts";
import { createPointsRuleRoutes } from "./index.ts";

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
const FRAMING = new Set([
  "origin-missing",
  "origin-mismatch",
  "cross-site",
  "body-too-large",
  "body-timeout",
  "content-length-invalid",
  "content-length-mismatch",
  "body-stream-error",
  SECOND_FACTOR_VECTOR,
]);
const vectorsOf = (id: string): Vector[] =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors.filter((v) => !FRAMING.has(v.name));

const ORIGIN = "https://ductura.example.invalid";
const ID = "00000000-0000-4000-8000-0000000000a1";
const WORK = "izmisljeni-rad-0001";
const TOKEN = "izmisljeni-token-nastavnika-000000000000001";
const HEADERS = {
  cookie: `__Host-ductus_session=${TOKEN}`,
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
};
const rulePath = (scope: string, id: string) => `/${scope}/assignments/${id}/points-rule`;
const workPath = (id: string) => `/teacher/works/${id}/points`;

let running: Running | undefined;
const recordTeaching = vi.fn<TeachingRecord>();
const calls: unknown[][] = [];
let reply: () => Promise<unknown> = async () => ({ status: "not_found" });

async function start(): Promise<string> {
  const port = Object.fromEntries(
    ["set", "readAsTeacher", "read", "work"].map((name) => [
      name,
      (...args: unknown[]) => (calls.push([name, ...args]), reply()),
    ]),
  ) as unknown as PointsRulePort;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createPointsRuleRoutes(port, recordTeaching),
  });
  return `http://127.0.0.1:${running.port}/api/v1`;
}

afterEach(async () => {
  recordTeaching.mockClear();
  calls.length = 0;
  reply = async () => ({ status: "not_found" });
  await running?.close();
  running = undefined;
});

function portAnswer(id: string, { status, body }: Vector["response"]): unknown {
  if (status === 200) {
    return {
      status: "read",
      ...(id === "teacher.work-points.get" ? { work: body } : { rule: body }),
    };
  }
  if (status === 401) return { status: "unauthorized" };
  if (status === 404) return { status: "not_found" };
  if (status === 422) return { status: "invalid_input" };
  throw new Error("izmišljen kvar baze");
}

describe.each([
  ["teacher.assignment-points-rule.put", "PUT"],
  ["teacher.assignment-points-rule.get", "GET"],
  ["student.assignment-points-rule.get", "GET"],
  ["teacher.work-points.get", "GET"],
])("%s", (id, method) => {
  it.each(vectorsOf(id).map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    reply = async () => portAnswer(id, v.response);
    const base = await start();
    const { assignmentId, documentId } = v.request.params;
    const at =
      documentId === undefined ? rulePath(id.split(".")[0]!, assignmentId!) : workPath(documentId);
    const got = await fetch(base + at, {
      method,
      headers: v.request.headers ?? {},
      ...(v.request.rawBody !== undefined || v.request.body !== undefined
        ? { body: v.request.rawBody ?? JSON.stringify(v.request.body) }
        : {}),
    });
    expect(got.status).toBe(v.response.status);
    const body = (await got.json()) as Record<string, unknown>;
    if (v.response.status < 300) expect(body).toEqual(v.response.body);
    else expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
    // Only an accepted PUT is recorded.
    expect(recordTeaching.mock.calls.map((call) => call.slice(2))).toEqual(
      method === "PUT" && v.response.status === 200
        ? [["assignment_changed", "assignment", assignmentId]]
        : [],
    );
  });
});

const DEDUCTION = { kind: "per_day", percent: 10 };
const BODY = { sumPoints: true, lateDeduction: DEDUCTION };
const RULE = { ...BODY, lateDeductionSetAt: "2026-10-01T08:00:00.000Z" };
const put = (base: string, id: string, body: unknown) =>
  fetch(base + rulePath("teacher", id), {
    method: "PUT",
    headers: HEADERS,
    body: JSON.stringify(body),
  });

describe("the teacher sets it", () => {
  it("the port gets the token, the id in lowercase and the settings", async () => {
    reply = async () => ({ status: "read", rule: RULE });
    const base = await start();
    const got = await put(base, ID.toUpperCase(), BODY);
    expect(await got.json()).toEqual(RULE);
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(calls).toEqual([["set", TOKEN, ID, BODY]]);
  });

  it.each([
    ["no late rule", { sumPoints: true }],
    ["no sum", { lateDeduction: null }],
    ["a percent of 0", { ...BODY, lateDeduction: { ...DEDUCTION, percent: 0 } }],
    ["a percent over 100", { ...BODY, lateDeduction: { ...DEDUCTION, percent: 101 } }],
    ["half a percent", { ...BODY, lateDeduction: { ...DEDUCTION, percent: 2.5 } }],
    ["hours of a daily rule", { ...BODY, lateDeduction: { ...DEDUCTION, afterHours: 24 } }],
    ["a threshold without hours", { ...BODY, lateDeduction: { kind: "threshold", percent: 10 } }],
    [
      "more than 30 days",
      { ...BODY, lateDeduction: { kind: "threshold", afterHours: 721, percent: 10 } },
    ],
    ["an unknown kind", { ...BODY, lateDeduction: { kind: "per_hour", percent: 10 } }],
    ["a grade", { ...BODY, grade: "5" }],
  ])("a body with %s is 422 and the port is not asked", async (_name, body) => {
    const base = await start();
    expect((await put(base, ID, body)).status).toBe(422);
    expect(calls).toEqual([]);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("a malformed id is 404 without the port; an answer outside the contract is 503, not recorded", async () => {
    const base = await start();
    expect((await put(base, "nije-uuid", BODY)).status).toBe(404);
    expect(calls).toEqual([]);
    reply = async () => ({ status: "read", rule: { ...RULE, grade: "5" } });
    expect((await put(base, ID, BODY)).status).toBe(503);
    expect(recordTeaching).not.toHaveBeenCalled();
  });
});

describe("the reads", () => {
  const get = (base: string, at: string, more: Record<string, string> = {}) =>
    fetch(base + at, { headers: { cookie: HEADERS.cookie, ...more } });

  it.each([
    ["readAsTeacher", rulePath("teacher", ID.toUpperCase()), ID],
    ["read", rulePath("student", ID.toUpperCase()), ID],
    ["work", workPath(WORK), WORK],
  ])("%s is asked alone, with the token and the id", async (method, at, id) => {
    const base = await start();
    expect((await get(base, at)).status).toBe(404);
    expect(calls).toEqual([[method, TOKEN, id]]);
  });

  it("a malformed id is 404 and a cross-site read 403, all without the port", async () => {
    const base = await start();
    for (const at of [rulePath("teacher", "x"), rulePath("student", "x"), workPath("%00")]) {
      expect((await get(base, at)).status).toBe(404);
    }
    for (const at of [rulePath("teacher", ID), rulePath("student", ID), workPath(WORK)]) {
      expect((await get(base, at, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    }
    expect(calls).toEqual([]);
  });

  it("a student is never told whether the points are added: that answer is 503", async () => {
    reply = async () => ({ status: "read", rule: RULE });
    const base = await start();
    expect((await get(base, rulePath("student", ID))).status).toBe(503);
  });

  it("with the names hidden an answer that still carries a submission is 503", async () => {
    reply = async () => ({
      status: "read",
      work: { sum: null, late: { withheld: true, submissions: [] } },
    });
    const base = await start();
    expect((await get(base, workPath(WORK))).status).toBe(503);
  });
});
