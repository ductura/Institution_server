import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createInstitutionReportsRoute, createInstitutionReportsRouteFor } from "./index.ts";
import { createInstitutionReportReader } from "../../database/index.ts";

// SRV-IZVJESCA-USTANOVE-CSV: GET /api/v1/institution/reports/export over a
// fake database. Who reads, which groups leave the database, the blurring and
// the record of each export are the database's (ZD401, ZD403, ZD422,
// 362-institution-reports-csv.sql); here the closed query, the mapping to the
// file, the errors and the refusal of any answer that is not whole. Every
// number is invented.
const PATH = "/api/v1/institution/reports/export";
const TOKEN = "T".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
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
    routes: [
      createInstitutionReportsRoute(createInstitutionReportReader(withActor), {
        now: () => new Date("2026-12-13T08:00:00Z"),
      }),
    ],
  });
});
afterAll(async () => server.close());
beforeEach(() => {
  query.mockReset();
});

function get(search: string, headers: Record<string, string> = { cookie: COOKIE }) {
  return fetch(`http://127.0.0.1:${server.port}${PATH}${search}`, { headers });
}

const activity = (over: Record<string, unknown> = {}) => ({
  week: "2026-W48",
  programme: "graduate",
  students: 35,
  started: 20,
  writing: 15,
  submitted: null,
  ...over,
});
const answer = (rows: unknown) => ({ rows: [{ rows }] });
const BOM = "﻿";
const ACTIVITY_HEADER = "week;programme;students;started;writing;submitted";

it("exports the activity of one week as CSV, with the token, the filters and an empty cell for a hidden count", async () => {
  query.mockResolvedValue(
    answer([
      activity(),
      activity({ programme: "unknown", students: 5, started: 0, writing: 0, submitted: 0 }),
    ]),
  );
  const response = await get("?report=activity&week=2026-W48&format=csv");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("content-disposition")).toBe(
    'attachment; filename="izvjesce-aktivnost-2026-12-13.csv"',
  );
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await response.arrayBuffer());
  expect(text).toBe(
    `${BOM}${ACTIVITY_HEADER}\r\n2026-W48;graduate;35;20;15;\r\n2026-W48;unknown;5;0;0;0\r\n`,
  );
  expect(query).toHaveBeenCalledTimes(1);
  const [token, sql, params] = query.mock.calls[0]!;
  expect(token).toBe(TOKEN);
  expect(sql).toContain("app.institution_report_activity($1, $2)");
  expect(params).toEqual(["2026-W48", null]);
});

it("exports the totals with all for an unfiltered week and the programme of the filter", async () => {
  query.mockResolvedValue(
    answer([activity({ week: null, started: 30, writing: 25, submitted: 20 })]),
  );
  const response = await get("?report=totals&programme=graduate&format=csv");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-disposition")).toBe(
    'attachment; filename="izvjesce-ukupno-2026-12-13.csv"',
  );
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await response.arrayBuffer());
  expect(text).toBe(`${BOM}${ACTIVITY_HEADER}\r\nall;graduate;35;30;25;20\r\n`);
  const [, sql, params] = query.mock.calls[0]!;
  expect(sql).toContain("app.institution_report_totals($1, $2)");
  expect(params).toEqual([null, "graduate"]);
});

it("exports the mentor workload without a week, the all row last; no mentor is named", async () => {
  query.mockResolvedValue(
    answer([
      { programme: "graduate", mentors: null, mentees: 10, awaitingReview: 5 },
      { programme: "all", mentors: 5, mentees: 15, awaitingReview: 5 },
    ]),
  );
  const response = await get("?report=mentor-workload&format=csv");
  expect(response.status).toBe(200);
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await response.arrayBuffer());
  expect(text).toBe(
    `${BOM}programme;mentors;mentees;awaitingReview\r\ngraduate;;10;5\r\nall;5;15;5\r\n`,
  );
  const [, sql, params] = query.mock.calls[0]!;
  expect(sql).toContain("app.institution_report_mentor_workload($1)");
  expect(params).toEqual([null]);
});

it("a report with no group of five students is the header row alone", async () => {
  query.mockResolvedValue(answer([]));
  const response = await get("?report=activity&programme=integrated&format=csv");
  expect(response.status).toBe(200);
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await response.arrayBuffer());
  expect(text).toBe(`${BOM}${ACTIVITY_HEADER}\r\n`);
});

it("maps the database's refusals: ZD401 is 401, ZD403 is 403 (another institution's administrator or any other account), ZD422 is 422", async () => {
  for (const [code, status] of [
    ["ZD401", 401],
    ["ZD403", 403],
    ["ZD422", 422],
  ] as const) {
    query.mockRejectedValueOnce(Object.assign(new Error(code), { code }));
    const response = await get("?report=totals&week=2026-W48&format=csv");
    expect(response.status, code).toBe(status);
    expect(response.headers.get("content-type")).toContain("application/json");
  }
});

it.each([
  ["no query", ""],
  ["no format", "?report=activity"],
  ["no report", "?format=csv"],
  ["an unknown report", "?report=names&format=csv"],
  ["another format", "?report=activity&format=xlsx"],
  ["an unknown parameter", "?report=activity&format=csv&course=k1"],
  ["a repeated parameter", "?report=activity&report=totals&format=csv"],
  ["a week that is not an ISO week", "?report=activity&week=2026-12-07&format=csv"],
  ["a lower-case week", "?report=activity&week=2026-w48&format=csv"],
  ["an unknown programme", "?report=activity&programme=master&format=csv"],
  ["all as a programme filter", "?report=totals&programme=all&format=csv"],
  ["a week with the mentor workload", "?report=mentor-workload&week=2026-W48&format=csv"],
])("%s is 422 for the administrator and reads (and records) nothing", async (_, search) => {
  // SRV-IZVJESCA-CSV-SAMO-ADMIN: the database checks the role first and then
  // refuses the week of the refused query (ZD422) before any read or record.
  query.mockRejectedValue(Object.assign(new Error("ZD422"), { code: "ZD422" }));
  const response = await get(search);
  expect(response.status).toBe(422);
  expect(response.headers.get("content-type")).toContain("application/json");
  expect(query).toHaveBeenCalledTimes(1);
  const [token, sql, params] = query.mock.calls[0]!;
  expect(token).toBe(TOKEN);
  expect(sql).toContain("app.institution_report_totals($1, $2)");
  expect(params).toEqual(["refused", null]);
});

it.each([
  ["ZD403", 403],
  ["ZD401", 401],
] as const)(
  "SRV-IZVJESCA-CSV-SAMO-ADMIN: a bad query of an account the database answers %s is %i, never 422",
  async (code, status) => {
    for (const search of [
      "",
      "?report=names&format=csv",
      "?report=activity&format=csv&course=k1",
    ]) {
      query.mockRejectedValueOnce(Object.assign(new Error(code), { code }));
      const response = await get(search);
      expect(response.status, search).toBe(status);
      expect(response.headers.get("content-type")).toContain("application/json");
    }
  },
);

it("SRV-IZVJESCA-CSV-SAMO-ADMIN: a bad query is never a file, whatever the database answers", async () => {
  query.mockResolvedValue(answer([activity({ week: null })]));
  const response = await get("?report=names&format=csv");
  expect(response.status).toBe(422);
  expect(response.headers.get("content-type")).toContain("application/json");
});

it("SRV-IZVJESCA-CSV-SAMO-ADMIN: a bad query on a database that fails is 503", async () => {
  query.mockRejectedValue(new Error("connection lost"));
  expect((await get("?report=names&format=csv")).status).toBe(503);
});

it("is 401 without a cookie and 403 cross-site, before any read", async () => {
  expect((await get("?report=activity&format=csv", {})).status).toBe(401);
  expect(
    (await get("?report=activity&format=csv", { cookie: COOKIE, "sec-fetch-site": "cross-site" }))
      .status,
  ).toBe(403);
  expect(query).not.toHaveBeenCalled();
});

it.each([
  ["a group under five", [activity({ students: 4 })]],
  ["a group that is not a multiple of five", [activity({ students: 37 })]],
  ["a subtotal from 1 to 4", [activity({ started: 3 })]],
  ["a subtotal above its group", [activity({ started: 40 })]],
  ["a name column", [{ ...activity(), name: "Ana" }]],
  ["a missing column", [{ week: "2026-W48", programme: "graduate", students: 35 }]],
  ["an unknown programme", [activity({ programme: "master" })]],
  ["an activity row without a week", [activity({ week: null })]],
  ["not an array", { week: "2026-W48" }],
])("an answer with %s is 503, never a file", async (_, rows) => {
  query.mockResolvedValue(answer(rows));
  const response = await get("?report=activity&format=csv");
  expect(response.status).toBe(503);
});

it("two totals rows are 503", async () => {
  query.mockResolvedValue(answer([activity({ week: null }), activity({ week: null })]));
  expect((await get("?report=totals&format=csv")).status).toBe(503);
});

it("a mentor workload row with a group under five is 503", async () => {
  query.mockResolvedValue(
    answer([{ programme: "all", mentors: 0, mentees: 3, awaitingReview: 0 }]),
  );
  expect((await get("?report=mentor-workload&format=csv")).status).toBe(503);
});

it("a database that fails is 503", async () => {
  query.mockRejectedValue(new Error("connection lost"));
  expect((await get("?report=activity&format=csv")).status).toBe(503);
});

it("the route over withActor is the contract's", () => {
  expect(createInstitutionReportsRouteFor({ withActor }).contract.id).toBe(
    "institution.reports-export.get",
  );
});
