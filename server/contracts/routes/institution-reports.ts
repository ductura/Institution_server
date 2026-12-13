// SRV-IZVJESCA-USTANOVE-CSV (owner decisions 12. 12. 2026., "CSV da", and
// 13. 12. 2026., Studio II): the aggregate reports of an institution as CSV
// files, for its confirmed administrator. Built on institution-usage-metrics-v1
// and institution-mentor-workload-v1; no row names an account, a person, a
// course or a work (docs/contracts/institution-reports-csv-v1.md,
// db/main/migrations/20261223580000_institution_reports_csv.sql).
import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { END } from "./teacher.ts";

/** The reports, a closed list. */
export const INSTITUTION_REPORTS = ["activity", "totals", "mentor-workload"] as const;
export type InstitutionReport = (typeof INSTITUTION_REPORTS)[number];

/** The study programmes (the level of study the institution supplies), a closed list. */
export const INSTITUTION_REPORT_PROGRAMMES = [
  "undergraduate",
  "graduate",
  "integrated",
  "unknown",
] as const;
export type InstitutionReportProgramme = (typeof INSTITUTION_REPORT_PROGRAMMES)[number];

/** The smallest group of students a row may describe. */
export const INSTITUTION_REPORT_MIN_GROUP = 5;

/** The complete weeks an activity report without a week covers. */
export const INSTITUTION_REPORT_WEEKS = 52;

/** The columns of each report, in order. */
export const INSTITUTION_REPORT_COLUMNS = {
  activity: ["week", "programme", "students", "started", "writing", "submitted"],
  totals: ["week", "programme", "students", "started", "writing", "submitted"],
  "mentor-workload": ["programme", "mentors", "mentees", "awaitingReview"],
} as const satisfies Record<InstitutionReport, readonly string[]>;

/** The name of each report's file, before the day of the export. */
export const INSTITUTION_REPORT_FILES = {
  activity: "izvjesce-aktivnost",
  totals: "izvjesce-ukupno",
  "mentor-workload": "izvjesce-mentori",
} as const satisfies Record<InstitutionReport, string>;

/** An ISO week, YYYY-Www. */
export const IsoWeek = Type.String({ pattern: `^\\d{4}-W\\d{2}${END}` });

export const institutionReportsExportGet = defineRoute({
  id: "institution.reports-export.get",
  method: "GET",
  path: "/api/v1/institution/reports/export",
  inventory: "app/api/institution/reports/export/route.ts",
  access: "institution_admin",
  summary: `A confirmed administrator's export of an aggregate report of the own institution as one CSV file. report=activity: per complete ISO week (Monday to Monday, Europe/Zagreb) and study programme, the students of the programme and how many of them started a work, saved a revision after the first or recorded a submission that week; without week the ${INSTITUTION_REPORT_WEEKS} complete weeks before the current one, in week order. report=totals: the same four numbers once, for the institution or the programme, over the week or over all the time before the current week (week and programme cells say all when not filtered). report=mentor-workload: per programme of the mentored students, and a last row all without a programme filter, the mentors with an open mentorship, their distinct students and the live submissions waiting for the mentor's review; it takes no week. The programme is the level of study the institution supplies (${INSTITUTION_REPORT_PROGRAMMES.join(", ")}). A row whose group of students is smaller than ${INSTITUTION_REPORT_MIN_GROUP} is left out; every count is 0, empty for 1 to 4, or else rounded down to a multiple of 5. No account, name, e-mail, OIB, course, assignment, work or text, and nothing about the rhythm of writing or authorship. Every export is recorded (who, when, which report, which filters) before the file is sent; a refused request records nothing. format=csv is text/csv; charset=utf-8 (RFC 4180, CRLF, UTF-8 byte order mark, ; as the separator); the header row names the columns of the report (activity and totals: ${INSTITUTION_REPORT_COLUMNS.activity.join(", ")}; mentor-workload: ${INSTITUTION_REPORT_COLUMNS["mentor-workload"].join(", ")}). Content-Disposition names the file izvjesce-aktivnost, izvjesce-ukupno or izvjesce-mentori, then -<day of the export, UTC>.csv. The institution comes from the session. 401 without a live session, 403 for an account that is not a confirmed administrator and for a read that is not same-origin. report and format are required; week is an ISO week YYYY-Www that has ended; a week with mentor-workload, a repeated or unknown parameter, or a value outside these bounds is 422 invalid_input and records nothing.`,
  request: {
    query: closed({
      report: Type.Union(INSTITUTION_REPORTS.map((report) => Type.Literal(report))),
      week: Type.Optional(IsoWeek),
      programme: Type.Optional(
        Type.Union(INSTITUTION_REPORT_PROGRAMMES.map((programme) => Type.Literal(programme))),
      ),
      format: Type.Literal("csv"),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the CSV bytes of the report, possibly only the header row",
      contentType: "text/csv",
      headers: ["content-disposition", "cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const institutionReportsRoutes = [institutionReportsExportGet] as const;
