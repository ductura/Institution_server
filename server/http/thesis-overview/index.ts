// SRV-V16-POPIS-FAKULTET: the thin HTTP adapter over createThesisOverviewStore.
// The database decides access (the administrator of the faculty only); this
// file checks the query and maps the RPC errors (ZD401, ZD403, ZD422) to the
// closed words of the contract.
import { Value } from "@sinclair/typebox/value";

import {
  THESIS_OVERVIEW_DEFAULT_LIMIT,
  institutionThesisOverviewGet,
  THESIS_REPORT_TOTALS_COLUMNS,
  institutionThesisReportCsvGet,
  institutionThesisReportFilteredCsvGet,
  institutionThesisReportFilteredGet,
  institutionThesisReportGet,
  institutionThesisReportTotalsCsvGet,
} from "../../contracts/index.ts";
import {
  createThesisOverviewStore,
  decodeThesisOverviewCursor,
  type ReportCount,
  type ThesisReport,
  type ThesisReportQuery,
  type ThesisReportTotals,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import {
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

const ERRORS = new Map<unknown, readonly [number, string]>([
  ["ZD401", [401, "unauthorized"]],
  ["ZD403", [403, "forbidden"]],
  ["ZD422", [422, "invalid_input"]],
]);
// The report also answers 404: an academic year with no course and no work.
const REPORT_ERRORS = new Map([...ERRORS, ["ZD404", [404, "not_found"] as const]]);

const KEYS = new Set(["stage", "limit", "after"]);

/** The query as the contract has it, or null: an unknown or repeated key, or a bad value. */
function queryOf(url: string | undefined) {
  const params = new URLSearchParams((url ?? "").split("?").slice(1).join("?"));
  const keys = [...params.keys()];
  if (keys.some((key) => !KEYS.has(key)) || new Set(keys).size !== keys.length) return null;
  const query = Object.fromEntries(params);
  if (!Value.Check(institutionThesisOverviewGet.request.query, query)) return null;
  if (query.after !== undefined && decodeThesisOverviewCursor(query.after) === null) return null;
  return {
    stage: query.stage ?? null,
    limit: query.limit === undefined ? THESIS_OVERVIEW_DEFAULT_LIMIT : Number(query.limit),
    after: query.after ?? null,
  };
}

type ReportContract =
  | typeof institutionThesisReportGet
  | typeof institutionThesisReportCsvGet
  | typeof institutionThesisReportFilteredGet
  | typeof institutionThesisReportFilteredCsvGet
  | typeof institutionThesisReportTotalsCsvGet;

/**
 * The report's query as the route's contract has it: academicYear (like
 * 2026/2027) on every report route, and week (YYYY-Www) and studyProgramme
 * on the filtered and totals routes (SRV-IZVJESCA-USTANOVE-DODATAK); each at
 * most once and no other. Undefined is a bad query; whether the week has
 * ended is judged by the database (ZD422).
 */
function reportQueryOf(
  contract: ReportContract,
  url: string | undefined,
): ThesisReportQuery | undefined {
  const params = new URLSearchParams((url ?? "").split("?").slice(1).join("?"));
  const keys = [...params.keys()];
  if (new Set(keys).size !== keys.length) return undefined;
  const query: Record<string, string> = Object.fromEntries(params);
  // The query schema is closed: a key the route does not take is refused.
  if (!Value.Check(contract.request.query, query)) return undefined;
  const year = params.get("academicYear");
  // The two years follow each other: 2026/2027, not 2026/2028.
  if (year !== null && Number(year.slice(5)) !== Number(year.slice(0, 4)) + 1) return undefined;
  return { academicYear: year, week: params.get("week"), programme: params.get("studyProgramme") };
}

/** One CSV cell: formula-like text gets an apostrophe, then RFC 4180 quoting. */
function csvCell(value: string | number | null): string {
  let text = value === null ? "" : String(value);
  if (/^[=+\-@\t\r]/u.test(text)) text = `'${text}`;
  return /[";\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** A hidden count in the CSV: "<5" stays, a count hidden to protect one is "x". */
const HIDDEN_CELL = "x";
const count = (value: ReportCount): string | number => (value === null ? HIDDEN_CELL : value);

/** The report as CSV: a byte order mark, ";" between cells, CRLF line ends. */
export function thesisReportCsv(report: ThesisReport): string {
  const rows: (string | number | null)[][] = [
    [
      "dimension",
      "group",
      "startsOn",
      "works",
      "submitted",
      "defended",
      "courses",
      "activeAssignments",
    ],
    ...report.academicYears.map((r) => [
      "academicYear",
      r.academicYear,
      null,
      count(r.works),
      count(r.submitted),
      count(r.defended),
      count(r.courses),
      count(r.activeAssignments),
    ]),
    ...report.workTypes.map((r) => [
      "workType",
      r.workType,
      null,
      count(r.works),
      count(r.submitted),
      count(r.defended),
      null,
      null,
    ]),
    ...report.stages.map((r) => ["stage", r.stage, null, count(r.works), null, null, null, null]),
    ...report.examTerms.map((r) => [
      "examTerm",
      r.name,
      r.startsOn,
      count(r.works),
      null,
      count(r.defended),
      null,
      null,
    ]),
  ];
  return `﻿${rows.map((row) => row.map(csvCell).join(";")).join("\r\n")}\r\n`;
}

/** The totals as CSV: a header row and one row; what was not narrowed says all or now. */
export function thesisReportTotalsCsv(totals: ThesisReportTotals, week: string | null): string {
  const rows: (string | number | null)[][] = [
    [...THESIS_REPORT_TOTALS_COLUMNS],
    [
      totals.academicYear ?? "all",
      week ?? "now",
      totals.studyProgramme ?? "all",
      count(totals.works),
      count(totals.submitted),
      count(totals.defended),
      count(totals.courses),
      count(totals.activeAssignments),
    ],
  ];
  return `﻿${rows.map((row) => row.map(csvCell).join(";")).join("\r\n")}\r\n`;
}

type ReportFormat = "json" | "csv" | "totals-csv";

function reportRoute(
  contract: ReportContract,
  store: ReturnType<typeof createThesisOverviewStore>,
  format: ReportFormat,
): Route {
  return {
    contract,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const query = reportQueryOf(contract, request.url);
      try {
        // The database answers who may read before the query is judged (403
        // first); for a bad query that costs only the check of the role.
        if (query === undefined) {
          await store.refuseBadQuery(token);
          return sendProblem(response, 422, "invalid_input");
        }
        const { report, totals } = await store.report(token, query);
        // The schema refuses any count from 1 to 4, for the CSV as for JSON.
        const success = institutionThesisReportGet.responses[0];
        if (!Value.Check(success.body, report)) throw new Error("invalid thesis report result");
        if (format === "json") return sendJson(response, success.status, report);
        for (const value of Object.values(totals))
          if (typeof value === "number" && value < 5)
            throw new Error("invalid thesis report total");
        const bytes = Buffer.from(
          format === "csv" ? thesisReportCsv(report) : thesisReportTotalsCsv(totals, query.week),
          "utf8",
        );
        response.writeHead(200, {
          "content-type": "text/csv; charset=utf-8",
          "content-length": String(bytes.byteLength),
          "content-disposition": `attachment; filename="${format === "csv" ? "thesis-report" : "thesis-report-totals"}.csv"`,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        });
        return void response.end(bytes);
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
        const refusal = REPORT_ERRORS.get(code);
        if (refusal !== undefined) return sendProblem(response, ...refusal);
        reportServerError("route", error, requestIdOf(response), contract.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** `reportWorkUnits`: the budget of one report, smaller only in tests. */
export function createThesisOverviewRoutesFor(
  main: { withActor: WithActor },
  reportWorkUnits?: number,
): Route[] {
  const store = createThesisOverviewStore(main.withActor, reportWorkUnits);
  const contract = institutionThesisOverviewGet;
  return [
    reportRoute(institutionThesisReportGet, store, "json"),
    reportRoute(institutionThesisReportCsvGet, store, "csv"),
    reportRoute(institutionThesisReportFilteredGet, store, "json"),
    reportRoute(institutionThesisReportFilteredCsvGet, store, "csv"),
    reportRoute(institutionThesisReportTotalsCsvGet, store, "totals-csv"),
    {
      contract,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const query = queryOf(request.url);
        try {
          // The database answers who may read before the query is judged, so a
          // caller who is no administrator reads 403 whatever the query is.
          const body = await store.overview(token, query ?? { stage: null, limit: 1, after: null });
          if (query === null) return sendProblem(response, 422, "invalid_input");
          const success = contract.responses[0];
          if (!Value.Check(success.body, body)) throw new Error("invalid thesis overview result");
          return sendJson(response, success.status, body);
        } catch (error) {
          const code =
            error && typeof error === "object" && "code" in error ? error.code : undefined;
          const refusal = ERRORS.get(code);
          if (refusal !== undefined) return sendProblem(response, ...refusal);
          reportServerError("route", error, requestIdOf(response), contract.id);
          return sendProblem(response, 503, "unavailable");
        }
      },
    },
  ];
}
