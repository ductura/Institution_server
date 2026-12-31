// 5-M21-SRV: the rule about a late submission on a real server with the real
// pipeline, over a fake port: the vectors of the five contracts, another's
// assignment read as 404 and 503 for an answer outside the contract. The framing
// vectors belong to the shared layers and are covered by their own tests. All
// values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { SECOND_FACTOR_VECTOR } from "../../contracts/index.ts";
import type { LateRulePort } from "../../database/index.ts";

import {
  createDatabases,
  createLayers,
  type Running,
  startServer,
  type TeachingRecord,
} from "../index.ts";
import { createLateRuleRoutes } from "./index.ts";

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
  { id: "teacher.assignment-late-rule.put", method: "PUT", scope: "teacher" },
  { id: "student.assignment-late-rule.get", method: "GET", scope: "student" },
  { id: "teacher.assignment-late-rule.get", method: "GET", scope: "teacher" },
  { id: "student.late-submissions.get", method: "GET", scope: "student" },
  { id: "teacher.late-submissions.get", method: "GET", scope: "teacher" },
] as const;
const path = (scope: string, assignmentId: string) =>
  `/${scope}/assignments/${assignmentId}/late-rule`;
const latePath = (scope: string, assignmentId: string, studentId?: string) =>
  `/${scope}/assignments/${assignmentId}${studentId === undefined ? "" : `/students/${studentId}`}/late-submissions`;

let running: Running | undefined;
const recordTeaching = vi.fn<TeachingRecord>();
const recorded = () => recordTeaching.mock.calls.map((call) => call.slice(2));
const calls: unknown[][] = [];
let reply: () => Promise<unknown> = async () => ({ status: "not_found" });

async function start(): Promise<string> {
  const port = {
    read: (...args: unknown[]) => (calls.push(["read", ...args]), reply()),
    readAsTeacher: (...args: unknown[]) => (calls.push(["readAsTeacher", ...args]), reply()),
    late: (...args: unknown[]) => (calls.push(["late", ...args]), reply()),
    lateAsTeacher: (...args: unknown[]) => (calls.push(["lateAsTeacher", ...args]), reply()),
    set: (...args: unknown[]) => (calls.push(["set", ...args]), reply()),
  } as unknown as LateRulePort;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createLateRuleRoutes(port, recordTeaching),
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

function portAnswer(id: string, v: Vector): unknown {
  const { status, body } = v.response;
  if (status === 200) {
    return id.endsWith("late-submissions.get")
      ? { status: "read", ...body }
      : { status: "read", rule: body };
  }
  if (status === 401) return { status: "unauthorized" };
  if (status === 404) return { status: "not_found" };
  if (status === 422) return { status: "invalid_input" };
  throw new Error("izmišljen kvar baze");
}

describe.each(ROUTES.map((r) => [r.id, r] as const))("%s", (id, route) => {
  const vectors = vectorsOf(id).filter((v) => !FRAMING.has(v.name));
  it.each(vectors.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    reply = async () => portAnswer(id, v);
    const base = await start();
    const { assignmentId, studentId } = v.request.params;
    const at = id.endsWith("late-submissions.get")
      ? latePath(route.scope, assignmentId!, studentId)
      : path(route.scope, assignmentId!);
    const got = await fetch(base + at, {
      method: route.method,
      headers: v.request.headers ?? {},
      ...(v.request.rawBody !== undefined || v.request.body !== undefined
        ? { body: v.request.rawBody ?? JSON.stringify(v.request.body) }
        : {}),
    });
    expect(got.status).toBe(v.response.status);
    const body = (await got.json()) as Record<string, unknown>;
    if (v.response.status < 300) expect(body).toEqual(v.response.body);
    else expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
    // KONZ-NASTAVA-SRV: only an accepted PUT is recorded; reads and refusals are not.
    const accepted = route.method === "PUT" && v.response.status === 200;
    expect(recorded()).toEqual(
      accepted
        ? [["deadline_changed", "assignment", v.request.params.assignmentId!.toLowerCase()]]
        : [],
    );
    if (accepted) expect(recordTeaching.mock.calls[0]?.[0]).toEqual(expect.any(String));
  });
});

const ID = "00000000-0000-4000-8000-0000000000a1";
const TEACHER = {
  cookie: "__Host-ductus_session=izmisljeni-token-nastavnika-000000000000001",
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
};
const STUDENT = { cookie: "__Host-ductus_session=izmisljeni-token-predaje-000000000000000000" };
const put = (base: string, assignment: string, body: string) =>
  fetch(base + path("teacher", assignment), { method: "PUT", headers: TEACHER, body });

const RULE = {
  lateSubmissionAllowed: false,
  consequence: "Izmišljena posljedica.",
  setAt: "2026-10-01T08:00:00.000Z",
};
const BODY = { lateSubmissionAllowed: false, consequence: "Izmišljena posljedica." };

describe("the teacher sets it", () => {
  it("the port gets the token, the id in lowercase and the rule", async () => {
    reply = async () => ({ status: "read", rule: RULE });
    const base = await start();
    const got = await put(base, ID.toUpperCase(), JSON.stringify(BODY));
    expect(await got.json()).toEqual(RULE);
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(calls).toEqual([["set", "izmisljeni-token-nastavnika-000000000000001", ID, BODY]]);
    expect(recorded()).toEqual([["deadline_changed", "assignment", ID]]);
  });

  it("a text the port refuses is 422 and not recorded", async () => {
    reply = async () => ({ status: "invalid_input" });
    const base = await start();
    expect((await put(base, ID, JSON.stringify({ ...BODY, consequence: " " }))).status).toBe(422);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("the longest text, 1000 characters, fits the body", async () => {
    reply = async () => ({ status: "read", rule: { ...RULE, consequence: "š".repeat(1000) } });
    const base = await start();
    const text = JSON.stringify({ ...BODY, consequence: "š".repeat(1000) });
    expect((await put(base, ID, text)).status).toBe(200);
  });

  it.each([
    ["a text value", { ...BODY, lateSubmissionAllowed: "da" }],
    ["no consequence", { lateSubmissionAllowed: true }],
    ["no value", { consequence: null }],
    ["points", { ...BODY, points: -2 }],
    ["an empty text", { ...BODY, consequence: "" }],
    ["a text over 1000 characters", { ...BODY, consequence: "a".repeat(1001) }],
  ])("a body with %s is 422 and the port is not asked", async (_name, body) => {
    const base = await start();
    expect((await put(base, ID, JSON.stringify(body))).status).toBe(422);
    expect(calls).toEqual([]);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("a malformed id and another's assignment are 404; only the second asks the port", async () => {
    const base = await start();
    expect((await put(base, "nije-uuid", JSON.stringify(BODY))).status).toBe(404);
    expect(calls).toEqual([]);
    expect((await put(base, ID, JSON.stringify(BODY))).status).toBe(404);
    expect(calls).toHaveLength(1);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("an answer outside the contract is 503, never sent or recorded", async () => {
    reply = async () => ({ status: "read", rule: { ...RULE, points: -2 } });
    const base = await start();
    expect((await put(base, ID, JSON.stringify(BODY))).status).toBe(503);
    expect(recordTeaching).not.toHaveBeenCalled();
  });
});

describe.each([
  ["student", "read", STUDENT, "izmisljeni-token-predaje-000000000000000000"],
  [
    "teacher",
    "readAsTeacher",
    { cookie: TEACHER.cookie },
    "izmisljeni-token-nastavnika-000000000000001",
  ],
] as const)("the %s reads it", (scope, method, headers, token) => {
  const get = (base: string, assignment: string, more: Record<string, string> = {}) =>
    fetch(base + path(scope, assignment), { headers: { ...headers, ...more } });

  it("only the own method of the port is asked, with the token and the id in lowercase", async () => {
    reply = async () => ({ status: "read", rule: RULE });
    const base = await start();
    const got = await get(base, ID.toUpperCase());
    expect(await got.json()).toEqual(RULE);
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(calls).toEqual([[method, token, ID]]);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("a malformed id is 404 and a cross-site read 403, both without the port", async () => {
    const base = await start();
    expect((await get(base, "nije-uuid")).status).toBe(404);
    expect((await get(base, ID, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("an answer outside the contract or a failing port is 503", async () => {
    reply = async () => ({ status: "read", rule: { ...RULE, setAt: null } });
    const base = await start();
    expect((await get(base, ID)).status).toBe(503);
    reply = async () => {
      throw new Error("izmišljen kvar baze");
    };
    expect((await get(base, ID)).status).toBe(503);
  });
});

describe("the late submissions", () => {
  const S = "00000000-0000-4000-8000-0000000000b1";
  const LATE = {
    submissionId: "00000000-0000-4000-8000-0000000000e1",
    attempt: 1,
    requestedAt: "2026-11-02T10:30:00.500Z",
    dueAt: "2026-11-01T22:59:00.000Z",
    lateBySeconds: 41461,
    rule: RULE,
  };
  const asStudent = (base: string, id: string, more: Record<string, string> = {}) =>
    fetch(base + latePath("student", id), { headers: { ...STUDENT, ...more } });
  const asTeacher = (base: string, id: string, student: string, more = {}) =>
    fetch(base + latePath("teacher", id, student), {
      headers: { cookie: TEACHER.cookie, ...more },
    });

  it("each reader asks only the own method, with the ids in lowercase", async () => {
    reply = async () => ({ status: "read", withheld: false, submissions: [LATE] });
    const base = await start();
    const teacher = await asTeacher(base, ID.toUpperCase(), S.toUpperCase());
    expect(await teacher.json()).toEqual({ withheld: false, submissions: [LATE] });
    expect(teacher.headers.get("cache-control")).toBe("no-store");
    const student = await asStudent(base, ID.toUpperCase());
    expect(await student.json()).toEqual({ submissions: [LATE] });
    expect(calls).toEqual([
      ["lateAsTeacher", "izmisljeni-token-nastavnika-000000000000001", ID, S],
      ["late", "izmisljeni-token-predaje-000000000000000000", ID],
    ]);
    expect(recordTeaching).not.toHaveBeenCalled();
  });

  it("with the names hidden an answer that still carries a submission is 503", async () => {
    reply = async () => ({ status: "read", withheld: true, submissions: [LATE] });
    const base = await start();
    const got = await asTeacher(base, ID, S);
    expect(got.status).toBe(503);
    expect(await got.text()).not.toContain(LATE.requestedAt);
  });

  it("a malformed id is 404 and a cross-site read 403, both without the port", async () => {
    const base = await start();
    expect((await asTeacher(base, "nije-uuid", S)).status).toBe(404);
    expect((await asTeacher(base, ID, "nije-uuid")).status).toBe(404);
    expect((await asStudent(base, "nije-uuid")).status).toBe(404);
    const crossSite = { "sec-fetch-site": "cross-site" };
    expect((await asTeacher(base, ID, S, crossSite)).status).toBe(403);
    expect((await asStudent(base, ID, crossSite)).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("points, or a submission that is not late, are outside the contract: 503", async () => {
    const base = await start();
    for (const wrong of [
      { ...LATE, points: -2 },
      { ...LATE, lateBySeconds: 0 },
    ]) {
      reply = async () => ({ status: "read", withheld: false, submissions: [wrong] });
      expect((await asTeacher(base, ID, S)).status).toBe(503);
      expect((await asStudent(base, ID)).status).toBe(503);
    }
  });
});
