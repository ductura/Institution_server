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
    routes: createThesisOverviewRoutesFor({ withActor }),
  });
  const base = `http://127.0.0.1:${running.port}/api/v1/institution/thesis-overview/report`;
  const get = (search = "", headers: Record<string, string> = { cookie: COOKIE }, suffix = "") =>
    fetch(base + suffix + search, { headers });
  return { get, query };
}

const sqlError = (code: string) => Object.assign(new Error("refused"), { code });
const line = (dimension: string, groupKey: string, extra: object = {}) => ({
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
const ROWS = [
  line("academic_year", "2026/2027", {
    works: 12,
    submitted: 7,
    defended: 3,
    courses: 4,
    activeAssignments: 9,
  }),
  line("academic_year", "2025/2026", { works: 2, submitted: 2, defended: 0, courses: 6 }),
  line("work_type", "master_thesis", { works: 9, submitted: 5, defended: 1 }),
  line("stage", "none", { works: 5 }),
  line("exam_term", "Zimski rok", { groupStart: "2027-02-01", works: 5, defended: 5 }),
  line("stage", "defended", { works: 0 }),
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
        academicYear: "2026/2027",
        works: 12,
        submitted: 7,
        defended: "<5",
        courses: "<5",
        activeAssignments: 9,
      },
      {
        academicYear: "2025/2026",
        works: "<5",
        submitted: "<5",
        defended: "<5",
        courses: 6,
        activeAssignments: "<5",
      },
    ],
    workTypes: [{ workType: "master_thesis", works: 9, submitted: 5, defended: "<5" }],
    stages: [{ stage: "none", works: 5 }],
    examTerms: [{ name: "Zimski rok", startsOn: "2027-02-01", works: 5, defended: 5 }],
  });
  expect(query.mock.calls[0]?.[1]).toEqual([null]);
});

it("names no person, no AI figure and no time in the answer", async () => {
  const { get } = await serve(ROWS);
  const text = await (await get()).text();
  expect(text).not.toMatch(/student|mentor|ai|risk|rank|time|minutes|duration/iu);
});

it("narrows to one academic year", async () => {
  const { get, query } = await serve(ROWS);
  expect((await get("?academicYear=2026/2027")).status).toBe(200);
  expect(query.mock.calls[0]?.[1]).toEqual(["2026/2027"]);
});

it("gives the same counts as CSV: byte order mark, semicolons, CRLF, formula text escaped", async () => {
  const { get } = await serve([
    ...ROWS,
    line("exam_term", "=Rok", { groupStart: "2027-06-01", works: 6, defended: 6 }),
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
  expect(text).toContain("workType;master_thesis;;9;5;<5;;\r\n");
  expect(text).toContain("stage;none;;5;;;;\r\n");
  expect(text).toContain("examTerm;Zimski rok;2027-02-01;5;;5;;\r\n");
  expect(text).toContain("examTerm;'=Rok;2027-06-01;6;;6;;\r\n");
  expect(text.endsWith("\r\n")).toBe(true);
});

it.each([
  ["a malformed year", "?academicYear=2026"],
  ["a year that does not follow", "?academicYear=2026/2028"],
  ["an unknown parameter", "?stage=none"],
  ["a repeated parameter", "?academicYear=2026/2027&academicYear=2025/2026"],
])("refuses %s with 422 (JSON and CSV)", async (_name, search) => {
  const { get } = await serve([], []);
  expect((await get(search)).status).toBe(422);
  expect((await get(search, { cookie: COOKIE }, "/csv")).status).toBe(422);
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
  const { get } = await serve(sqlError("ZD403"));
  expect((await get("?order=desc")).status).toBe(403);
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
