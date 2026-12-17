// GET /api/v1/institution/reports/export (SRV-IZVJESCA-USTANOVE-CSV,
// institution.reports-export.get): an aggregate report of the own institution
// as one CSV file, for its confirmed administrator. The database decides who
// reads (ZD401, ZD403), checks the filters (ZD422), leaves out every group of
// fewer than five students, blurs the counts and records the export in the
// same transaction as the read; the handler adds the same-origin read, the
// closed query and the file. Nothing is sent unless every row is whole.
// SRV-IZVJESCA-CSV-SAMO-ADMIN (owner 13. 12. 2026.): only the administrator
// of the own institution; every other account reads 403, a bad query too.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  INSTITUTION_REPORT_COLUMNS,
  INSTITUTION_REPORT_FILES,
  type InstitutionReport,
  institutionReportsExportGet,
} from "../../contracts/index.ts";
import {
  createInstitutionReportReader,
  type InstitutionReportQuery,
  type InstitutionReportReader,
  type InstitutionReportRows,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { reportServerError, requestIdOf, sendProblem, type Route } from "../index.ts";

const KEYS = new Set(["report", "week", "programme", "format"]);

/**
 * The query a bad request is answered with (SRV-IZVJESCA-CSV-SAMO-ADMIN): the
 * database checks the role first (ZD401, ZD403) and then refuses this week
 * (ZD422) before it reads or records anything, so an account that is not a
 * confirmed administrator reads 403 whatever it asked, as in the thesis report.
 */
export const REFUSED_REPORT_QUERY: InstitutionReportQuery = {
  report: "totals",
  week: "refused",
  programme: null,
};

/** The export's query, or null for anything outside the contract. */
export function reportQueryOf(url: string | undefined): InstitutionReportQuery | null {
  const target = url ?? "";
  const at = target.indexOf("?");
  const params = new URLSearchParams(at < 0 ? "" : target.slice(at + 1));
  const keys = [...params.keys()];
  if (keys.some((key) => !KEYS.has(key)) || new Set(keys).size !== keys.length) return null;
  const query = Object.fromEntries(params);
  if (!Value.Check(institutionReportsExportGet.request.query!, query)) return null;
  const report = query.report as InstitutionReport;
  if (report === "mentor-workload" && query.week !== undefined) return null;
  return { report, week: query.week ?? null, programme: query.programme ?? null };
}

/**
 * One CSV cell, as in the other exports (action-log/export.ts): text a
 * spreadsheet would read as a formula (= + - @, a tab or a carriage return
 * first) gets a leading apostrophe, then RFC 4180 quoting with ";".
 */
export function csvCell(text: string): string {
  const safe = /^[=+\-@\t\r]/u.test(text) ? `'${text}` : text;
  return /[";\r\n]/u.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

const cell = (value: string | number | null): string =>
  csvCell(value === null ? "" : String(value));

/** The lines of a report, without the header; a count hidden under five is an empty cell. */
export function reportLines(rows: InstitutionReportRows): string[] {
  if (rows.report === "mentor-workload") {
    return rows.rows.map((row) =>
      [row.programme, row.mentors, row.mentees, row.awaitingReview].map(cell).join(";"),
    );
  }
  return rows.rows.map((row) =>
    [
      row.week ?? "all",
      row.programme ?? "all",
      row.students,
      row.started,
      row.writing,
      row.submitted,
    ]
      .map(cell)
      .join(";"),
  );
}

/** The bytes of the file: a byte order mark, the header and the lines, each ended by CRLF. */
export function reportCsv(report: InstitutionReport, lines: readonly string[]): Uint8Array {
  const header = INSTITUTION_REPORT_COLUMNS[report].join(";");
  return new TextEncoder().encode(`﻿${[header, ...lines].join("\r\n")}\r\n`);
}

function sendFile(
  response: ServerResponse,
  report: InstitutionReport,
  bytes: Uint8Array,
  now: Date,
): void {
  const day = now.toISOString().slice(0, 10);
  response.writeHead(200, {
    "content-type": "text/csv; charset=utf-8",
    "content-length": String(bytes.byteLength),
    "content-disposition": `attachment; filename="${INSTITUTION_REPORT_FILES[report]}-${day}.csv"`,
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(Buffer.from(bytes));
}

export type InstitutionReportsRouteOptions = {
  /** The clock of the file name; tests pin it. */
  readonly now?: () => Date;
};

/** The administrator's export over a reader of the reports. */
export function createInstitutionReportsRoute(
  read: InstitutionReportReader,
  options: InstitutionReportsRouteOptions = {},
): Route {
  const contract = institutionReportsExportGet;
  const now = options.now ?? (() => new Date());
  return {
    contract,
    async handle(request, response) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const query = reportQueryOf(request.url);
      try {
        if (query === null) {
          const refused = await read(token, REFUSED_REPORT_QUERY);
          if (refused.status === "unauthenticated")
            return sendProblem(response, 401, "unauthorized");
          if (refused.status === "forbidden") return sendProblem(response, 403, "forbidden");
          // Never a file for a bad query, whatever the database answered.
          return sendProblem(response, 422, "invalid_input");
        }
        const result = await read(token, query);
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
        if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
        return sendFile(
          response,
          query.report,
          reportCsv(query.report, reportLines(result)),
          now(),
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      sendProblem(response, 503, "unavailable");
    },
  };
}

/** The route over main's application withActor; server/server.ts mounts it. */
export function createInstitutionReportsRouteFor({ withActor }: { withActor: WithActor }): Route {
  return createInstitutionReportsRoute(createInstitutionReportReader(withActor));
}
