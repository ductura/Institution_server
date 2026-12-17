// SRV-V16-POPIS-FAKULTET (val16-razlika, Ductus#2058): the administrator of a
// faculty reads the theses of the faculty for the registrar's office: kind of
// work, mentor, student, stage after the submission, date of the defence, state
// of the topic and size of the committee. Read only; nothing here enters a grade
// or an export. The order is the date of the defence (works with none last),
// then the id of the mentorship: no ranking of students. Access is decided by
// the database (app.read_thesis_overview in 20261220140000_thesis_overview.sql):
// the administrator of the faculty only, and only the works of that faculty.
import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { INSTITUTION_REPORT_PROGRAMMES, IsoWeek } from "./institution-reports.ts";
import { Name } from "./teacher.ts";

const DocumentId = Type.String({ minLength: 1, maxLength: 256 });
const Instant = Type.String({
  pattern: `^\\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])T(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(?:\\.\\d{1,3})?(?:Z|[+-](?:[01]\\d|2[0-3]):[0-5]\\d)$`,
});
export const THESIS_OVERVIEW_STAGES = [
  "none",
  "submitted_to_office",
  "defense_scheduled",
  "defended",
] as const;
export const THESIS_OVERVIEW_WORK_TYPES = [
  "bachelor_thesis",
  "master_thesis",
  "specialist_thesis",
  "doctoral_thesis",
] as const;
export const THESIS_OVERVIEW_TOPIC_STATES = ["none", "proposed", "approved", "returned"] as const;
export const THESIS_OVERVIEW_DEFAULT_LIMIT = 50;
export const THESIS_OVERVIEW_MAX_LIMIT = 200;

const Stage = Type.Union(THESIS_OVERVIEW_STAGES.map((stage) => Type.Literal(stage)));
const Person = Type.Union([closed({ givenName: Name, familyName: Name }), Type.Null()]);

const ThesisOverviewRow = closed({
  /** Null until the student opens the work. */
  documentId: Type.Union([DocumentId, Type.Null()]),
  workType: Type.Union(THESIS_OVERVIEW_WORK_TYPES.map((type) => Type.Literal(type))),
  /** Null when the account holds no name pair; never a stand-in. */
  mentorName: Person,
  studentName: Person,
  stage: Stage,
  defenseAt: Type.Union([Instant, Type.Null()]),
  topicState: Type.Union(THESIS_OVERVIEW_TOPIC_STATES.map((state) => Type.Literal(state))),
  committeeSize: Type.Integer({ minimum: 0, maximum: 5 }),
});

const ThesisOverview = closed({
  works: Type.Array(ThesisOverviewRow, { maxItems: THESIS_OVERVIEW_MAX_LIMIT }),
  /** The opaque key of the last row, or null on the last page. */
  next: Type.Union([Type.String({ pattern: "^[A-Za-z0-9_-]{1,120}$" }), Type.Null()]),
});

export const institutionThesisOverviewGet = defineRoute({
  id: "institution.thesis-overview.get",
  method: "GET",
  path: "/api/v1/institution/thesis-overview",
  inventory: "app/api/institution/thesis-overview/route.ts",
  access: "institution_admin",
  summary:
    "The theses of the administrator's faculty for the registrar's office: kind of work, mentor, student, stage after the submission, date of the defence, state of the topic and number of committee members. Read only, in the order of the date of the defence (works with none last), then the id of the mentorship: no ranking and no grade. Query: stage (one of none, submitted_to_office, defense_scheduled, defended), limit (1 to 200, default 50) and after (the next of the previous page, so no page skips or repeats a work). Any other parameter, a repeated one and a value that is none of these are 422. Another faculty's works are never seen. A teacher, a student and anyone else with a session are 403.",
  request: {
    query: closed({
      stage: Type.Optional(Stage),
      limit: Type.Optional(Type.String({ pattern: "^(?:[1-9]|[1-9]\\d|1\\d\\d|200)$" })),
      after: Type.Optional(Type.String({ pattern: "^[A-Za-z0-9_-]{1,120}$" })),
    }),
  },
  responses: [
    {
      status: 200,
      description: "A page of theses, possibly none",
      body: ThesisOverview,
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

// NF-A-IZVJESCE-DEKANAT-SRV (Ductus#2064): the report for the dean's office.
// Counts per group only: by academic year, kind of work, stage of the theses and
// exam term. No student, no mentor, no AI indicator, no ranking and no measure
// of time (PRODUCT section 5). A group below five is the text "<5", and the
// schema refuses any other count below five, so no answer carries a small group.
// A count that would let a reader work a "<5" out by subtraction is null
// (hidden to protect it; at least five).
export const THESIS_REPORT_MIN_GROUP = 5;
export const THESIS_REPORT_SMALL = "<5";

const Count = Type.Union([
  Type.Integer({ minimum: THESIS_REPORT_MIN_GROUP, maximum: 2_147_483_647 }),
  Type.Literal(THESIS_REPORT_SMALL),
  Type.Null(),
]);
const AcademicYear = Type.String({ pattern: "^[0-9]{4}/[0-9]{4}$" });

const ThesisReport = closed({
  minimumGroup: Type.Literal(THESIS_REPORT_MIN_GROUP),
  academicYears: Type.Array(
    closed({
      academicYear: AcademicYear,
      works: Count,
      submitted: Count,
      defended: Count,
      courses: Count,
      activeAssignments: Count,
    }),
    { maxItems: 200 },
  ),
  workTypes: Type.Array(
    closed({
      workType: Type.Union(THESIS_OVERVIEW_WORK_TYPES.map((type) => Type.Literal(type))),
      works: Count,
      submitted: Count,
      defended: Count,
    }),
    { maxItems: 4 },
  ),
  stages: Type.Array(closed({ stage: Stage, works: Count }), { maxItems: 4 }),
  examTerms: Type.Array(
    closed({
      name: Type.String({ minLength: 1, maxLength: 120 }),
      startsOn: Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
      works: Count,
      defended: Count,
    }),
    { maxItems: 500 },
  ),
});

const reportQuery = closed({ academicYear: Type.Optional(AcademicYear) });
const reportErrors = [
  error(401, "unauthorized"),
  error(403, "forbidden"),
  error(404, "not_found"),
  error(422, "invalid_input"),
  error(503, "unavailable"),
];
const REPORT_NOTE =
  "Counts per group for the dean's office: by academic year (works, handed in, defended, courses, active assignments), by kind of work, by stage and by exam term. Only sums per group; a group below five is the text \"<5\", and a count that would let a reader work one out by subtraction (within one answer or between the answers for each year and for all years) is null. No student, no mentor, no AI indicator, no ranking and no measure of time. Query: academicYear (like 2026/2027) narrows it to one year; a year with no course and no work is 404, a malformed one and any other or repeated parameter are 422. Only the administrator of the faculty reads it and only the own faculty's counts; anyone else with a session is 403.";

export const institutionThesisReportGet = defineRoute({
  id: "institution.thesis-report.get",
  method: "GET",
  path: "/api/v1/institution/thesis-overview/report",
  inventory: "app/api/institution/thesis-overview/report/route.ts",
  access: "institution_admin",
  summary: REPORT_NOTE,
  request: { query: reportQuery },
  responses: [
    {
      status: 200,
      description: "The counts per group, possibly none",
      body: ThesisReport,
      headers: ["cache-control"],
    },
  ],
  errors: reportErrors,
});

export const institutionThesisReportCsvGet = defineRoute({
  id: "institution.thesis-report-csv.get",
  method: "GET",
  path: "/api/v1/institution/thesis-overview/report/csv",
  inventory: "app/api/institution/thesis-overview/report/csv/route.ts",
  access: "institution_admin",
  summary: `The same counts as institution.thesis-report.get as CSV: UTF-8 with a byte order mark, semicolon between cells, CRLF line ends, columns dimension;group;startsOn;works;submitted;defended;courses;activeAssignments (a cell that does not apply is empty, a count hidden to protect a \"<5\" is x). ${REPORT_NOTE}`,
  request: { query: reportQuery },
  responses: [
    {
      status: 200,
      description: "the CSV bytes of the report",
      contentType: "text/csv",
      headers: ["content-disposition", "cache-control"],
    },
  ],
  errors: reportErrors,
});

// SRV-IZVJESCA-USTANOVE-DODATAK (Studio II, owner 13. 12. 2026.): the same
// report narrowed by an ended ISO week (as it stood at the end of that week)
// and by study programme (the level of study, as in
// institution.reports-export.get), and the export of its totals. New routes
// beside the two above, whose query stays academicYear only (contracts:breaking).
// The hiding is decided once over every year, every programme and the totals,
// the same for every one of these routes, so neither one answer nor two
// answers of one moment compared give a "<5" back.
export const THESIS_REPORT_PROGRAMMES = INSTITUTION_REPORT_PROGRAMMES;
const filteredQuery = closed({
  academicYear: Type.Optional(AcademicYear),
  week: Type.Optional(IsoWeek),
  studyProgramme: Type.Optional(
    Type.Union(THESIS_REPORT_PROGRAMMES.map((programme) => Type.Literal(programme))),
  ),
});
const FILTER_NOTE = `Query: academicYear (like 2026/2027) narrows it to one year; a year with no course and no work is 404. week (an ISO week YYYY-Www, Monday to Monday in Europe/Zagreb, that has ended before the current one) gives the counts as they stood at the end of that week: the works whose mentorship had started, each in the stage last recorded before then, the courses made before then and the assignments whose version then was not yet past its due time. studyProgramme (${THESIS_REPORT_PROGRAMMES.join(", ")}: the level of study the institution supplies now, unknown without one) narrows the works, kinds, stages and exam terms to the students of that programme; courses and active assignments are of no programme and stay those of the faculty. Each parameter at most once; any other or repeated parameter, a malformed value and a week that has not ended are 422. The hiding is decided once over every year, every programme and every total, the same as in institution.thesis-report.get, so no answer and no comparison of two answers of one moment gives a "<5" back. Only the administrator of the faculty reads it and only the own faculty's counts; anyone else with a session is 403 before the query is judged.`;

export const institutionThesisReportFilteredGet = defineRoute({
  id: "institution.thesis-report-filtered.get",
  method: "GET",
  path: "/api/v1/institution/thesis-overview/report/filtered",
  inventory: "app/api/institution/thesis-overview/report/filtered/route.ts",
  access: "institution_admin",
  summary: `The counts of institution.thesis-report.get, narrowed by week and study programme as well as by academic year. Only sums per group; a group below five is the text "<5", and a count that would let a reader work one out by subtraction is null. No student, no mentor, no AI indicator, no ranking and no measure of time. ${FILTER_NOTE}`,
  request: { query: filteredQuery },
  responses: [
    {
      status: 200,
      description: "The counts per group, possibly none",
      body: ThesisReport,
      headers: ["cache-control"],
    },
  ],
  errors: reportErrors,
});

export const institutionThesisReportFilteredCsvGet = defineRoute({
  id: "institution.thesis-report-filtered-csv.get",
  method: "GET",
  path: "/api/v1/institution/thesis-overview/report/filtered/csv",
  inventory: "app/api/institution/thesis-overview/report/filtered/csv/route.ts",
  access: "institution_admin",
  summary: `The counts of institution.thesis-report-filtered.get as CSV, with the columns of institution.thesis-report-csv.get: UTF-8 with a byte order mark, semicolon between cells, CRLF line ends, columns dimension;group;startsOn;works;submitted;defended;courses;activeAssignments (a cell that does not apply is empty, a count hidden to protect a "<5" is x). ${FILTER_NOTE}`,
  request: { query: filteredQuery },
  responses: [
    {
      status: 200,
      description: "the CSV bytes of the report",
      contentType: "text/csv",
      headers: ["content-disposition", "cache-control"],
    },
  ],
  errors: reportErrors,
});

/** The columns of the CSV of the totals, in order. */
export const THESIS_REPORT_TOTALS_COLUMNS = [
  "academicYear",
  "week",
  "studyProgramme",
  "works",
  "submitted",
  "defended",
  "courses",
  "activeAssignments",
] as const;

export const institutionThesisReportTotalsCsvGet = defineRoute({
  id: "institution.thesis-report-totals-csv.get",
  method: "GET",
  path: "/api/v1/institution/thesis-overview/report/totals/csv",
  inventory: "app/api/institution/thesis-overview/report/totals/csv/route.ts",
  access: "institution_admin",
  summary: `The totals of the report as one CSV row under a header row: UTF-8 with a byte order mark, semicolon between cells, CRLF line ends, columns ${THESIS_REPORT_TOTALS_COLUMNS.join(";")}. The row sums every work and course of the asked academic year (or of all years) and study programme (or all), at the end of the asked week (or now); academicYear, week and studyProgramme say what was asked, all or now when nothing was. A total below five is <5 and a total hidden to protect a "<5" elsewhere is x. ${FILTER_NOTE}`,
  request: { query: filteredQuery },
  responses: [
    {
      status: 200,
      description: "the CSV bytes of the totals",
      contentType: "text/csv",
      headers: ["content-disposition", "cache-control"],
    },
  ],
  errors: reportErrors,
});

export const thesisOverviewRoutes = [
  institutionThesisOverviewGet,
  institutionThesisReportGet,
  institutionThesisReportCsvGet,
  institutionThesisReportFilteredGet,
  institutionThesisReportFilteredCsvGet,
  institutionThesisReportTotalsCsvGet,
] as const;
