import type { WithActor } from "../index.ts";

// SRV-IZVJESCA-USTANOVE-CSV: one call of one of the three definer RPCs
// (db/main/migrations/20261223530000_institution_reports_csv.sql), as one
// JSON array so the function's order survives (WITH ORDINALITY). The call
// also records the export, in the same transaction as the read. The database
// decides who reads (ZD401, ZD403) and refuses a filter outside its bounds
// (ZD422); this module checks that every row is whole and nothing more.

export type InstitutionReportName = "activity" | "totals" | "mentor-workload";

export type InstitutionReportQuery = {
  readonly report: InstitutionReportName;
  /** ISO week YYYY-Www, or null for no week filter. */
  readonly week: string | null;
  /** One of the programmes, or null for every programme. */
  readonly programme: string | null;
};

/** A count: 0, null for 1 to 4, else a multiple of five. */
export type BlurredCount = number | null;

export type ActivityReportRow = {
  /** YYYY-Www, or null in the totals without a week filter (all). */
  readonly week: string | null;
  /** The programme, or null in the totals without a programme filter (all). */
  readonly programme: string | null;
  readonly students: number;
  readonly started: BlurredCount;
  readonly writing: BlurredCount;
  readonly submitted: BlurredCount;
};

export type MentorWorkloadReportRow = {
  /** The programme of the mentored students, or "all". */
  readonly programme: string;
  readonly mentors: BlurredCount;
  readonly mentees: number;
  readonly awaitingReview: BlurredCount;
};

export type InstitutionReportRows =
  | { readonly report: "activity" | "totals"; readonly rows: readonly ActivityReportRow[] }
  | { readonly report: "mentor-workload"; readonly rows: readonly MentorWorkloadReportRow[] };

export type InstitutionReportResult =
  | { readonly status: "unauthenticated" }
  | { readonly status: "forbidden" }
  | { readonly status: "invalid" }
  | ({ readonly status: "ok" } & InstitutionReportRows);

const ACTIVITY_SQL = (fn: string) => `SELECT COALESCE(json_agg(json_build_object(
  'week', r.week, 'programme', r.programme, 'students', r.students, 'started', r.started,
  'writing', r.writing, 'submitted', r.submitted) ORDER BY r.ord), '[]'::json) AS "rows"
  FROM ${fn}($1, $2) WITH ORDINALITY
    AS r (as_of, week, programme, students, started, writing, submitted, ord)`;

const SQL = {
  activity: ACTIVITY_SQL("app.institution_report_activity"),
  totals: ACTIVITY_SQL("app.institution_report_totals"),
  "mentor-workload": `SELECT COALESCE(json_agg(json_build_object(
  'programme', r.programme, 'mentors', r.mentors, 'mentees', r.mentees,
  'awaitingReview', r.awaiting_review) ORDER BY r.ord), '[]'::json) AS "rows"
  FROM app.institution_report_mentor_workload($1) WITH ORDINALITY
    AS r (as_of, programme, mentors, mentees, awaiting_review, ord)`,
} as const satisfies Record<InstitutionReportName, string>;

const PROGRAMMES = new Set(["undergraduate", "graduate", "integrated", "unknown"]);
const WEEK = /^\d{4}-W\d{2}$/u;
const MAX_ROWS = 52 * 4;

const own = (value: object, key: string): unknown =>
  Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;

const isGroup = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 5 && (value as number) % 5 === 0;

const isCount = (value: unknown): value is BlurredCount =>
  value === null || value === 0 || isGroup(value);

const hasKeys = (value: object, keys: readonly string[]): boolean => {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
};

const ACTIVITY_KEYS = ["week", "programme", "students", "started", "writing", "submitted"];
const WORKLOAD_KEYS = ["programme", "mentors", "mentees", "awaitingReview"];

/** One activity or totals row, or null when it is not whole. */
export function parseActivityRow(value: unknown, totals: boolean): ActivityReportRow | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  if (!hasKeys(value, ACTIVITY_KEYS)) return null;
  const week = own(value, "week");
  const programme = own(value, "programme");
  const students = own(value, "students");
  const started = own(value, "started");
  const writing = own(value, "writing");
  const submitted = own(value, "submitted");
  const weekOk = typeof week === "string" ? WEEK.test(week) : totals && week === null;
  const programmeOk =
    typeof programme === "string" ? PROGRAMMES.has(programme) : totals && programme === null;
  if (!weekOk || !programmeOk || !isGroup(students)) return null;
  if (!isCount(started) || !isCount(writing) || !isCount(submitted)) return null;
  for (const part of [started, writing, submitted])
    if (part !== null && part > students) return null;
  return {
    week: week as string | null,
    programme: programme as string | null,
    students,
    started,
    writing,
    submitted,
  };
}

/** One mentor workload row, or null when it is not whole. */
export function parseMentorWorkloadRow(value: unknown): MentorWorkloadReportRow | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  if (!hasKeys(value, WORKLOAD_KEYS)) return null;
  const programme = own(value, "programme");
  const mentors = own(value, "mentors");
  const mentees = own(value, "mentees");
  const awaitingReview = own(value, "awaitingReview");
  if (typeof programme !== "string" || !(PROGRAMMES.has(programme) || programme === "all")) {
    return null;
  }
  if (!isGroup(mentees) || !isCount(mentors) || !isCount(awaitingReview)) return null;
  return { programme, mentors, mentees, awaitingReview };
}

/** The rows of a report, or null when any is not whole or there are too many. */
export function parseReportRows(
  report: InstitutionReportName,
  value: unknown,
): InstitutionReportRows | null {
  if (!Array.isArray(value) || value.length > MAX_ROWS) return null;
  if (report === "totals" && value.length > 1) return null;
  if (report === "mentor-workload") {
    const rows = value.map(parseMentorWorkloadRow);
    return rows.every((row) => row !== null) ? { report, rows } : null;
  }
  const rows = value.map((row) => parseActivityRow(row, report === "totals"));
  return rows.every((row) => row !== null) ? { report, rows } : null;
}

const codeOf = (error: unknown): unknown =>
  typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;

export type InstitutionReportReader = (
  token: string,
  query: InstitutionReportQuery,
) => Promise<InstitutionReportResult>;

/** The administrator's export of one report; throws on an answer that is not whole. */
export function createInstitutionReportReader(withActor: WithActor): InstitutionReportReader {
  return async (token, query) => {
    const params =
      query.report === "mentor-workload" ? [query.programme] : [query.week, query.programme];
    let rows: readonly Record<string, unknown>[];
    try {
      ({ rows } = await withActor(token, (tx) =>
        tx.query<Record<string, unknown>>(SQL[query.report], params),
      ));
    } catch (error) {
      if (codeOf(error) === "ZD401") return { status: "unauthenticated" };
      if (codeOf(error) === "ZD403") return { status: "forbidden" };
      if (codeOf(error) === "ZD422") return { status: "invalid" };
      throw error;
    }
    if (rows.length !== 1) throw new Error("institution report: expected one row");
    const parsed = parseReportRows(query.report, rows[0]!.rows);
    if (parsed === null) throw new Error("institution report: invalid answer");
    return { status: "ok", ...parsed };
  };
}
