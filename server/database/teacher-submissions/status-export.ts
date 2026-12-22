// NF-N-IZVOZ-SRV (Ductus#2064, NAS-R20): the rows of the teacher's export of
// submission states, one assignment or a whole course, through the two
// database functions of 20261221830000. The database decides access and
// writes the trail row in the same call (one transaction under withActor):
// 'forbidden' (an existing assignment or course of the institution without
// the relation of a teacher of the course) is kept apart from 'not_found'
// (unknown, another institution's, a practice assignment), and an allowed
// export with no student is an empty list, never a refusal. Every row is
// checked here; one the port cannot vouch for makes the answer unavailable,
// never a partial file.
import type { WithActor } from "../index.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type StatusExportFormat = "csv" | "xlsx";
export type StatusExportWorkState = "not_started" | "in_progress" | "submitted";

export type StatusExportRow = {
  /** Null in the export of one assignment. */
  readonly assignmentTitle: string | null;
  /** The label of the student while the assignment hides the names. */
  readonly studentId: string;
  readonly givenName: string | null;
  readonly familyName: string | null;
  readonly workState: StatusExportWorkState;
  /** ISO instant of the submitted minute, null without a submission or while names are hidden. */
  readonly submittedMinute: string | null;
  /** Null without a submission or while names are hidden. */
  readonly afterDeadline: boolean | null;
  /** ISO instant, null when no extension moved the deadline past the due date or names are hidden. */
  readonly extendedDueAt: string | null;
  readonly revisionCount: number;
};

export type StatusExportRead =
  | { readonly status: "ok"; readonly rows: readonly StatusExportRow[] }
  | {
      readonly status:
        "unauthenticated" | "forbidden" | "not_found" | "invalid_input" | "unavailable";
    };

export type StatusExportReader = (
  token: string,
  id: string,
  format: StatusExportFormat,
) => Promise<StatusExportRead>;

// ARH-S8c: a row of an assignment that hides the names (collaboration.anonymous_grading_hides) is
// "withheld": the student is a label, the rows are in the order of the labels, as on the screen,
// and the row has no names, no minute, no "after the deadline" and no extension. Every other row
// keeps the database's order (hr-x-icu). A student without a label gives a null id, which the
// check below refuses.
const exportSql = (rows: string) => `WITH e AS MATERIALIZED (
  SELECT x.*, x.student_id IS NOT NULL
              AND coalesce(collaboration.anonymous_grading_hides(x.of_assignment), false) AS hidden,
         min(x.ordinality) OVER (PARTITION BY x.of_assignment) AS first_row
    FROM (${rows}) x
), student AS (
  SELECT h.of_assignment, r.student_id, r.shown_id
    FROM (SELECT of_assignment, array_agg(student_id) AS ids
            FROM e WHERE hidden GROUP BY of_assignment) h
   CROSS JOIN LATERAL collaboration.anonymous_grading_shown_ids(h.of_assignment, h.ids) r
)
SELECT e.outcome, e.assignment_id, e.assignment_title,
       CASE WHEN e.student_id IS NOT NULL THEN e.hidden END AS withheld,
       CASE WHEN e.hidden THEN s.shown_id ELSE e.student_id END AS student_id,
       CASE WHEN NOT e.hidden THEN e.given_name END AS given_name,
       CASE WHEN NOT e.hidden THEN e.family_name END AS family_name,
       e.work_state,
       CASE WHEN NOT e.hidden THEN e.submitted_minute END AS submitted_minute,
       CASE WHEN NOT e.hidden THEN e.after_deadline END AS after_deadline,
       CASE WHEN NOT e.hidden THEN e.extended_due_at END AS extended_due_at,
       e.revision_count
  FROM e
  LEFT JOIN student s ON s.of_assignment = e.of_assignment AND s.student_id = e.student_id
 ORDER BY e.first_row, CASE WHEN e.hidden THEN s.shown_id END, e.ordinality`;
const ASSIGNMENT_SQL = exportSql(`SELECT $1::uuid AS of_assignment, NULL::uuid AS assignment_id,
         NULL::text AS assignment_title, r.*
    FROM app.assignment_status_export($1::uuid, $2::text) WITH ORDINALITY AS r`);
const COURSE_SQL = exportSql(`SELECT r.assignment_id AS of_assignment, r.*
    FROM app.course_status_export($1::uuid, $2::text) WITH ORDINALITY AS r`);

const WORK_STATES: readonly StatusExportWorkState[] = ["not_started", "in_progress", "submitted"];

function instant(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  return undefined;
}

function nameOf(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

/** One checked row, or null when the row is not what the functions return. */
function rowOf(raw: Record<string, unknown>, course: boolean): StatusExportRow | null {
  const studentId = raw.student_id;
  const state = raw.work_state;
  const given = nameOf(raw.given_name);
  const family = nameOf(raw.family_name);
  const submitted = instant(raw.submitted_minute);
  const extended = instant(raw.extended_due_at);
  const after = raw.after_deadline;
  const count = raw.revision_count;
  const { withheld } = raw;
  if (
    typeof studentId !== "string" ||
    !UUID.test(studentId) ||
    !WORK_STATES.includes(state as StatusExportWorkState) ||
    given === undefined ||
    family === undefined ||
    submitted === undefined ||
    extended === undefined ||
    (after !== null && typeof after !== "boolean") ||
    typeof withheld !== "boolean" ||
    (withheld
      ? [given, family, submitted, after, extended].some((value) => value !== null)
      : (state === "submitted") !== (submitted !== null && after !== null)) ||
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count < 0
  ) {
    return null;
  }
  let title: string | null = null;
  if (course) {
    const assignmentId = raw.assignment_id;
    if (typeof assignmentId !== "string" || !UUID.test(assignmentId)) return null;
    if (typeof raw.assignment_title !== "string" || raw.assignment_title === "") return null;
    title = raw.assignment_title;
  } else if (raw.assignment_id !== null || raw.assignment_title !== null) {
    return null;
  }
  return {
    assignmentTitle: title,
    studentId,
    givenName: given,
    familyName: family,
    workState: state as StatusExportWorkState,
    submittedMinute: submitted,
    afterDeadline: after as boolean | null,
    extendedDueAt: extended,
    revisionCount: count,
  };
}

/** The rows of one function call, checked as one answer. */
export function statusExportOf(
  rows: readonly Record<string, unknown>[],
  course: boolean,
): StatusExportRead {
  if (rows.length === 0) return { status: "unavailable" };
  const outcomes = new Set(rows.map((row) => row.outcome));
  if (outcomes.size !== 1) return { status: "unavailable" };
  const outcome = rows[0]?.outcome;
  if (outcome === "forbidden" || outcome === "not_found") {
    return rows.length === 1 ? { status: outcome } : { status: "unavailable" };
  }
  if (outcome !== "ok") return { status: "unavailable" };
  // An allowed export with no student is one row without a student.
  if (rows.length === 1 && rows[0]?.student_id === null) {
    const only = rows[0];
    const empty = Object.entries(only).every(([key, value]) => key === "outcome" || value === null);
    return empty ? { status: "ok", rows: [] } : { status: "unavailable" };
  }
  // The database gives the rows in the order of the file (hr-x-icu); it is kept.
  const checked: StatusExportRow[] = [];
  for (const raw of rows) {
    const row = rowOf(raw, course);
    if (row === null) return { status: "unavailable" };
    checked.push(row);
  }
  return { status: "ok", rows: checked };
}

function createReader(withActor: WithActor, sql: string, course: boolean): StatusExportReader {
  return async (token, id, format) => {
    const key = id.toLowerCase();
    if (!UUID.test(key)) return { status: "not_found" };
    if (format !== "csv" && format !== "xlsx") return { status: "invalid_input" };
    let rows: Record<string, unknown>[];
    try {
      rows = (await withActor(token, (tx) => tx.query<Record<string, unknown>>(sql, [key, format])))
        .rows;
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code === "ZD401") return { status: "unauthenticated" };
      if (code === "ZD422") return { status: "invalid_input" };
      return { status: "unavailable" };
    }
    return statusExportOf(rows, course);
  };
}

/** teacher.assignment-status-export.get: the rows of one assignment. */
export function createAssignmentStatusExportReader(withActor: WithActor): StatusExportReader {
  return createReader(withActor, ASSIGNMENT_SQL, false);
}

/** teacher.course-status-export.get: the rows of every assignment of a course that is not practice. */
export function createCourseStatusExportReader(withActor: WithActor): StatusExportReader {
  return createReader(withActor, COURSE_SQL, true);
}
