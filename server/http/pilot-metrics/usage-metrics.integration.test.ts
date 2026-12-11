import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { InstitutionUsageMetrics, SESSION_ROLES } from "../../contracts/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createInstitutionUsageMetricsRouteFor } from "./index.ts";

// PIL-KORISTENJE-SRV: GET /api/v1/institution/usage-metrics over a fake
// database. Who reads is the database's (ZD401, ZD403, 339-usage-metrics.sql);
// here the mapping to the contract, the errors and the refusal of any answer
// outside the contract. Every number and day is invented.
const PATH = "/api/v1/institution/usage-metrics";
const TOKEN = "T".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const AS_OF = "2026-12-10T23:00:00+00:00";
const query = vi.fn();
const withActor: WithActor = (token, run) =>
  run({ query: query.bind(null, token) } as ActorTransaction);
let server: Running;

beforeAll(async () => {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    databases: createDatabases(),
    routes: [createInstitutionUsageMetricsRouteFor({ withActor })],
  });
});
afterAll(async () => server.close());
beforeEach(() => {
  query.mockReset();
});

function get(path = PATH, headers: Record<string, string> = { cookie: COOKIE }) {
  return fetch(`http://127.0.0.1:${server.port}${path}`, { headers });
}

const day = (i: number) => new Date(Date.UTC(2026, 10, 13 + i)).toISOString().slice(0, 10);

/** The rows of app.institution_usage_active(): 28 days x 6 roles. */
const activeRows = (users: (i: number, role: string) => number | null = () => 0) =>
  Array.from({ length: 28 }, (_, i) =>
    SESSION_ROLES.map((role) => ({ asOf: AS_OF, day: day(i), role, users: users(i, role) })),
  ).flat();

const step = (
  flow: string,
  stepNo: number,
  name: string,
  reached: number | null,
  stoppedAfter: number | null,
) => ({
  asOf: AS_OF,
  flow,
  stepNo,
  step: name,
  reached,
  stoppedAfter,
});
const FLOWS = [
  step("student", 1, "signed_in", 40, 5),
  step("student", 2, "opened_assignment", 35, 10),
  step("student", 3, "writing", 25, null),
  step("student", 4, "submitted", 20, null),
  step("teacher", 1, "submitted", 20, null),
  step("teacher", 2, "reviewed", 15, 5),
  step("teacher", 3, "feedback", 10, null),
  step("teacher", 4, "graded", 5, null),
];

it("answers the aggregate numbers in the contract's shape, with the token of the cookie", async () => {
  query.mockResolvedValue({
    rows: [
      {
        active: activeRows((i, role) =>
          role === "student" && i === 27 ? 15 : role === "teacher" ? null : 0,
        ),
        flows: FLOWS,
      },
    ],
  });
  const response = await get();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = (await response.json()) as InstitutionUsageMetrics;
  expect(query).toHaveBeenCalledWith(
    TOKEN,
    expect.stringContaining("app.institution_usage_active()"),
  );
  expect(body.asOf).toBe("2026-12-10T23:00:00.000Z");
  expect(body.minimumGroup).toBe(5);
  expect(body.active).toHaveLength(28);
  expect(body.active[0]!.day).toBe("2026-11-13");
  expect(body.active[27]).toEqual({
    day: "2026-12-10",
    byRole: [
      { role: "institution_admin", users: 0 },
      { role: "network_engineer", users: 0 },
      { role: "mentor", users: 0 },
      { role: "teacher", users: null },
      { role: "student", users: 15 },
      { role: "none", users: 0 },
    ],
  });
  expect(body.flows.student.map((s) => [s.step, s.reached, s.stoppedAfter])).toEqual([
    ["signed_in", 40, 5],
    ["opened_assignment", 35, 10],
    ["writing", 25, null],
    ["submitted", 20, null],
  ]);
  expect(body.flows.teacher.map((s) => s.step)).toEqual([
    "submitted",
    "reviewed",
    "feedback",
    "graded",
  ]);
  expect(JSON.stringify(body)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/u);
});

it("puts days and steps in order whatever order the rows come in", async () => {
  query.mockResolvedValue({
    rows: [{ active: activeRows().reverse(), flows: [...FLOWS].reverse() }],
  });
  const response = await get();
  expect(response.status).toBe(200);
  const body = (await response.json()) as InstitutionUsageMetrics;
  expect(body.active.map((d) => d.day)).toEqual(Array.from({ length: 28 }, (_, i) => day(i)));
  expect(body.flows.student.map((s) => s.step)).toEqual([
    "signed_in",
    "opened_assignment",
    "writing",
    "submitted",
  ]);
});

it("maps the database's refusals: no session 401, not an administrator 403", async () => {
  query.mockRejectedValueOnce(Object.assign(new Error("not authenticated"), { code: "ZD401" }));
  const unauthenticated = await get();
  expect(unauthenticated.status).toBe(401);
  expect(((await unauthenticated.json()) as { code: string }).code).toBe("unauthorized");
  query.mockRejectedValueOnce(Object.assign(new Error("forbidden"), { code: "ZD403" }));
  const forbidden = await get();
  expect(forbidden.status).toBe(403);
  expect(((await forbidden.json()) as { code: string }).code).toBe("forbidden");
});

it("refuses without a cookie, cross-site and with any query, before the database", async () => {
  expect((await get(PATH, {})).status).toBe(401);
  expect((await get(PATH, { cookie: COOKIE, "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect((await get(`${PATH}?institution=fak-b`)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
});

it.each([
  ["a count of three", () => ({ active: activeRows((i) => (i === 0 ? 3 : 0)), flows: FLOWS })],
  [
    "a count not rounded down to five",
    () => ({ active: activeRows(), flows: [{ ...FLOWS[0]!, reached: 41 }, ...FLOWS.slice(1)] }),
  ],
  ["a missing day", () => ({ active: activeRows().slice(6), flows: FLOWS })],
  [
    "a role twice and another missing",
    () => ({
      active: activeRows().map((row, i) => (i === 0 ? { ...row, role: "student" } : row)),
      flows: FLOWS,
    }),
  ],
  [
    "steps named out of order",
    () => ({
      active: activeRows(),
      flows: [
        { ...FLOWS[0]!, step: "opened_assignment" },
        { ...FLOWS[1]!, step: "signed_in" },
        ...FLOWS.slice(2),
      ],
    }),
  ],
  ["a step missing", () => ({ active: activeRows(), flows: FLOWS.slice(1) })],
  [
    "a last step that stops",
    () => ({
      active: activeRows(),
      flows: [...FLOWS.slice(0, 7), { ...FLOWS[7]!, stoppedAfter: 0 }],
    }),
  ],
  [
    "two cutoffs",
    () => ({
      active: activeRows(),
      flows: [{ ...FLOWS[0]!, asOf: "2026-12-11T23:00:00+00:00" }, ...FLOWS.slice(1)],
    }),
  ],
  ["no rows at all", () => ({ active: null, flows: null })],
])("answers 503 for an answer outside the contract: %s", async (_name, row) => {
  query.mockResolvedValue({ rows: [row()] });
  const response = await get();
  expect(response.status).toBe(503);
});

it("answers 503 when the database fails", async () => {
  query.mockRejectedValue(new Error("connection refused"));
  expect((await get()).status).toBe(503);
});
