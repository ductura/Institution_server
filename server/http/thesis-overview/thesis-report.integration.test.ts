import { Value } from "@sinclair/typebox/value";
import { afterEach, expect, it, vi } from "vitest";

import { institutionThesisReportGet } from "../../contracts/index.ts";
import { type WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createThesisOverviewRoutesFor } from "./index.ts";

// NF-A-IZVJESCE-DEKANAT-SRV: the report for the dean's office over a scripted
// database. Every name and number is invented.
const TOKEN = "T".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ORIGIN = "https://ductura.example.invalid";

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Answer = object[] | Error;
async function serve(...answers: Answer[]) {
  return serveWith(undefined, ...answers);
}
async function serveWith(reportWorkUnits: number | undefined, ...answers: Answer[]) {
  await running?.close();
  const query = vi.fn(async (_sql: string, _values?: readonly unknown[]) => {
    const answer = answers.shift() ?? [];
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const withActor: WithActor = (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        const rows = await query(sql, values);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createThesisOverviewRoutesFor({ withActor }, reportWorkUnits),
  });
  const base = `http://127.0.0.1:${running.port}/api/v1/institution/thesis-overview/report`;
  const get = (search = "", headers: Record<string, string> = { cookie: COOKIE }, suffix = "") =>
    fetch(base + suffix + search, { headers });
  return { get, query };
}

const sqlError = (code: string) => Object.assign(new Error("refused"), { code });
const line = (academicYear: string, dimension: string, groupKey: string, extra: object = {}) => ({
  academicYear,
  dimension,
  groupKey,
  groupStart: null,
  works: 0,
  submitted: 0,
  defended: 0,
  courses: 0,
  activeAssignments: 0,
  ...extra,
});
// Every sum holds: 12 master theses in 2026/2027, 2 bachelor theses in 2025/2026.
const Y1 = "2026/2027";
const Y0 = "2025/2026";
const ROWS = [
  line(Y1, "academic_year", Y1, { works: 12, submitted: 7, courses: 4, activeAssignments: 9 }),
  line(Y0, "academic_year", Y0, { works: 2, submitted: 2, courses: 6 }),
  line(Y1, "work_type", "master_thesis", { works: 12, submitted: 7 }),
  line(Y0, "work_type", "bachelor_thesis", { works: 2, submitted: 2 }),
  line(Y1, "stage", "none", { works: 5 }),
  line(Y1, "stage", "defense_scheduled", { works: 7, submitted: 7 }),
  line(Y0, "stage", "defense_scheduled", { works: 2, submitted: 2 }),
  line(Y1, "exam_term", "Zimski rok", { groupStart: "2027-02-01", works: 5, submitted: 5 }),
  line(Y1, "stage", "defended", { works: 0 }),
];

it("reads the counts, hides every group below five and leaves out empty groups", async () => {
  const { get, query } = await serve(ROWS);
  const response = await get();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    minimumGroup: 5,
    academicYears: [
      {
        academicYear: Y1,
        works: 12,
        submitted: 7,
        defended: "<5",
        courses: "<5",
        activeAssignments: 9,
      },
      {
        academicYear: Y0,
        works: "<5",
        submitted: "<5",
        defended: "<5",
        courses: 6,
        activeAssignments: "<5",
      },
    ],
    workTypes: [
      { workType: "bachelor_thesis", works: "<5", submitted: "<5", defended: "<5" },
      { workType: "master_thesis", works: 12, submitted: 7, defended: "<5" },
    ],
    // Over all years 9 works have a defence day, 7 of 2026/2027: the 9 would
    // give back the 2 of 2025/2026, so it is hidden too.
    stages: [
      { stage: "defense_scheduled", works: null },
      { stage: "none", works: 5 },
    ],
    examTerms: [{ name: "Zimski rok", startsOn: "2027-02-01", works: 5, defended: "<5" }],
  });
  expect(query.mock.calls[0]?.[1]).toEqual([null]);
});

it("names no person, no AI figure and no time in the answer", async () => {
  const { get } = await serve(ROWS);
  const text = await (await get()).text();
  expect(text).not.toMatch(/student|mentor|ai|risk|rank|time|minutes|duration/iu);
});

it("narrows to one academic year, hiding as over all years", async () => {
  const { get, query } = await serve(ROWS);
  const response = await get("?academicYear=2026/2027");
  expect(response.status).toBe(200);
  expect(query.mock.calls[0]?.[1]).toEqual(["2026/2027"]);
  const body = (await response.json()) as { academicYears: unknown[]; stages: unknown[] };
  expect(body.academicYears).toHaveLength(1);
  expect(body.stages).toEqual([
    { stage: "defense_scheduled", works: 7 },
    { stage: "none", works: 5 },
  ]);
});

it("gives the same counts as CSV: byte order mark, semicolons, CRLF, formula text escaped", async () => {
  const { get } = await serve([
    ...ROWS,
    line(Y1, "exam_term", "=Rok", { groupStart: "2027-06-01", works: 2, submitted: 2 }),
  ]);
  const response = await get("", { cookie: COOKIE }, "/csv");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toMatch(/^text\/csv/u);
  expect(response.headers.get("content-disposition")).toBe(
    'attachment; filename="thesis-report.csv"',
  );
  const bytes = Buffer.from(await response.arrayBuffer());
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const text = `\uFEFF${bytes.subarray(3).toString("utf8")}`;
  expect(
    text.startsWith(
      "﻿dimension;group;startsOn;works;submitted;defended;courses;activeAssignments\r\n",
    ),
  ).toBe(true);
  expect(text).toContain("academicYear;2026/2027;;12;7;<5;<5;9\r\n");
  expect(text).toContain("workType;master_thesis;;12;7;<5;;\r\n");
  expect(text).toContain("stage;none;;5;;;;\r\n");
  // A count hidden to protect a "<5" is "x", not empty (which means "does not apply").
  expect(text).toContain("stage;defense_scheduled;;x;;;;\r\n");
  expect(text).toContain("examTerm;Zimski rok;2027-02-01;5;;<5;;\r\n");
  expect(text).toContain("examTerm;'=Rok;2027-06-01;<5;;<5;;\r\n");
  expect(text.endsWith("\r\n")).toBe(true);
});

it.each([
  ["a malformed year", "?academicYear=2026"],
  ["a year that does not follow", "?academicYear=2026/2028"],
  ["an unknown parameter", "?stage=none"],
  ["a repeated parameter", "?academicYear=2026/2027&academicYear=2025/2026"],
])("refuses %s with 422 (JSON and CSV)", async (_name, search) => {
  const { get, query } = await serve([], []);
  expect((await get(search)).status).toBe(422);
  expect((await get(search, { cookie: COOKIE }, "/csv")).status).toBe(422);
  // Only the check of the role runs, never the report itself (nalaz 2).
  expect(query.mock.calls.map(([sql, values]) => [sql, values])).toEqual([
    ["SELECT 1 FROM app.read_thesis_report('-')", undefined],
    ["SELECT 1 FROM app.read_thesis_report('-')", undefined],
  ]);
});

it("checks the CSV against the schema as it checks JSON (nalaz 3)", async () => {
  // A kind of work the contract does not know fails the schema: 503, no bytes.
  const odd = [
    line(Y1, "academic_year", Y1, { works: 6 }),
    line(Y1, "work_type", "essay", { works: 6 }),
  ];
  const { get } = await serve(odd, odd);
  expect((await get()).status).toBe(503);
  const csv = await get("", { cookie: COOKIE }, "/csv");
  expect(csv.status).toBe(503);
  expect(csv.headers.get("content-type")).not.toMatch(/csv/u);
});

it("is 401 without a session cookie, before the database", async () => {
  const { get, query } = await serve(ROWS);
  expect((await get("", {})).status).toBe(401);
  expect((await get("", {}, "/csv")).status).toBe(401);
  expect(query).not.toHaveBeenCalled();
});

it.each([
  ["ZD401", 401, "unauthorized"],
  ["ZD403", 403, "forbidden"],
  ["ZD404", 404, "not_found"],
  ["ZD422", 422, "invalid_input"],
])("maps %s to %i", async (code, status, word) => {
  const { get } = await serve(sqlError(code), sqlError(code));
  const json = await get("?academicYear=2024/2025");
  expect(json.status).toBe(status);
  expect(((await json.json()) as { error: string }).error).toBe(word);
  expect((await get("?academicYear=2024/2025", { cookie: COOKIE }, "/csv")).status).toBe(status);
});

it("a caller who is no administrator reads 403 whatever the query is", async () => {
  const { get, query } = await serve(sqlError("ZD403"));
  expect((await get("?order=desc")).status).toBe(403);
  expect(query.mock.calls[0]?.[0]).toBe("SELECT 1 FROM app.read_thesis_report('-')");
});

it("any other database failure is 503", async () => {
  const { get } = await serve(new Error("down"));
  expect((await get()).status).toBe(503);
});

it("the schema itself refuses a number from 1 to 4 and carries no person, AI or time field", () => {
  const body = {
    minimumGroup: 5,
    academicYears: [],
    workTypes: [{ workType: "master_thesis", works: 3, submitted: "<5", defended: "<5" }],
    stages: [],
    examTerms: [],
  };
  const schema = institutionThesisReportGet.responses[0].body;
  expect(Value.Check(schema, body)).toBe(false);
  expect(Value.Check(schema, { ...body, workTypes: [] })).toBe(true);
  expect(JSON.stringify(schema)).not.toMatch(
    /student|mentor|"ai|risk|rank|duration|minutes|rhythm/iu,
  );
});

// Review thread report.ts:233: a report whose check of small counts would run
// over its budget is refused whole, for JSON and CSV alike: 503, no counts.
it("a report over its budget of work is 503, never part of a report", async () => {
  const { get } = await serveWith(1, ROWS, ROWS);
  const json = await get();
  expect(json.status).toBe(503);
  expect(JSON.stringify(await json.json())).not.toContain("academicYears");
  const csv = await get("", { cookie: COOKIE }, "/csv");
  expect(csv.status).toBe(503);
  expect(csv.headers.get("content-type")).not.toMatch(/csv/u);
});
