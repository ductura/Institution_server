// NF-N-KAL-SRV (Ductus#2064): the port of the teacher's deadline calendar. One
// withActor transaction of one STABLE statement, nothing written; who asks
// comes only from the session token. No function is new: the statement joins
// the functions that already decide what a teacher may read, each for the
// assignments of the courses the caller teaches and the mentorships the
// caller mentors (list_teacher_courses, read_assignment_milestones,
// deadline_extensions, late_submission_exceptions, consultation_slot_details,
// read_work_milestones). The reason of an extension or an exception, the
// student and every count of lateness are left out in the statement itself.
// Every row is checked whole: a row the port cannot vouch for, or more rows
// than the contract allows, makes the whole read unavailable, never a part.
import type { WithActor } from "./with-actor.ts";

export const DEADLINE_CALENDAR_KINDS = [
  "assignment_due",
  "milestone_due",
  "extension",
  "late_exception",
  "consultation",
  "mentorship_due",
  "mentorship_milestone",
] as const;
export type DeadlineCalendarKind = (typeof DEADLINE_CALENDAR_KINDS)[number];

/** The longest range of days (both ends included) and the most items of one answer. */
export const DEADLINE_CALENDAR_MAX_DAYS = 92;
export const DEADLINE_CALENDAR_MAX_ITEMS = 1000;

export type DeadlineCalendarItem = {
  readonly kind: DeadlineCalendarKind;
  readonly at: string;
  readonly day: string;
  readonly title: string;
  readonly label: string | null;
  readonly state: "requested" | "countered" | "confirmed" | null;
  readonly assignmentId: string;
  readonly courseId: string | null;
  readonly courseName: string | null;
  readonly mentorshipId: string | null;
};

export type DeadlineCalendarRead =
  | { readonly status: "ok"; readonly items: readonly DeadlineCalendarItem[] }
  | { readonly status: "unauthenticated" | "forbidden" | "unavailable" };
export type DeadlineCalendarReader = (
  token: string,
  range: { readonly from: string; readonly to: string },
) => Promise<DeadlineCalendarRead>;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/u;

/** The number of a calendar day, or null when the text is not a real date. */
function dayNumber(day: string): number | null {
  const match = DAY.exec(day);
  if (match === null) return null;
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const at = Date.UTC(year, month - 1, date);
  const check = new Date(at);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== date
  ) {
    return null;
  }
  return at / 86_400_000;
}

/** True for two real days, from not after to, at most 92 days with both included. */
export function isDeadlineCalendarRange(from: string, to: string): boolean {
  const first = dayNumber(from);
  const last = dayNumber(to);
  return (
    first !== null &&
    last !== null &&
    last >= first &&
    last - first + 1 <= DEADLINE_CALENDAR_MAX_DAYS
  );
}

// The one statement of the read. The range is the days from $1 to $2 of
// Europe/Zagreb, from the first midnight on up to the midnight after the last
// day. Extensions and exceptions are read as their current state: the latest
// of each student (or of the whole assignment), one item for the same kind,
// instant and target, so neither the reason nor the number of students shows.
// The order is the contract's: instant, kind, assignment, label.
export const DEADLINE_CALENDAR_SQL = `
WITH bounds AS (
  SELECT ($1::date)::timestamp AT TIME ZONE 'Europe/Zagreb' AS lo,
         (($2::date + 1)::timestamp) AT TIME ZONE 'Europe/Zagreb' AS hi
),
taught AS (
  SELECT DISTINCT l.course_id, l.course_name, l.assignment_id, l.title, l.due_at
    FROM institution.list_teacher_courses() l
   WHERE l.assignment_id IS NOT NULL
),
mentored AS (
  SELECT m.id AS mentorship_id, a.id AS assignment_id, v.title, v.due_at, w.document_id
    FROM institution.mentorship m
    JOIN institution.assignment a ON a.mentorship_id = m.id AND a.institution_id = m.institution_id
    JOIN institution.assignment_version v ON v.assignment_id = a.id AND v.version_no = a.current_version
    LEFT JOIN LATERAL (SELECT x.document_id FROM app.assignment_works(a.id) x
                        WHERE x.student_id = m.student_id) w ON true
   WHERE m.institution_id = app.current_institution_id()
     AND m.ended_at IS NULL
     AND institution.actor_mentorship_role(m.id) = 'teacher'
),
-- Only works that exist, fixed before the functions below take their document.
documented AS MATERIALIZED (
  SELECT n.* FROM mentored n WHERE n.document_id IS NOT NULL
),
events AS (
  SELECT 'assignment_due' AS kind, t.due_at AS at, t.title, NULL::text AS label, NULL::text AS state,
         t.assignment_id, t.course_id, t.course_name, NULL::uuid AS mentorship_id
    FROM taught t
  UNION ALL
  SELECT 'milestone_due', x.due_at, t.title, x.title, NULL, t.assignment_id, t.course_id, t.course_name, NULL
    FROM taught t CROSS JOIN LATERAL app.read_assignment_milestones(t.assignment_id) x
  UNION ALL
  SELECT 'extension', x.due_at, t.title, NULL, NULL, t.assignment_id, t.course_id, t.course_name, NULL
    FROM taught t CROSS JOIN LATERAL (
      SELECT e.due_at,
             row_number() OVER (PARTITION BY coalesce(e.student_id, '00000000-0000-0000-0000-000000000000'::uuid)
                                ORDER BY e.created_at DESC, e.id DESC) AS rn
        FROM institution.deadline_extensions(t.assignment_id) e) x
   WHERE x.rn = 1
  UNION ALL
  SELECT 'late_exception', x.until_at, t.title, NULL, NULL, t.assignment_id, t.course_id, t.course_name, NULL
    FROM taught t CROSS JOIN LATERAL (
      SELECT e.until_at,
             row_number() OVER (PARTITION BY e.student_id ORDER BY e.created_at DESC, e.id DESC) AS rn
        FROM institution.late_submission_exceptions(t.assignment_id) e) x
   WHERE x.rn = 1
  UNION ALL
  -- The deadline in force: the published one, or the latest extension when it is later.
  SELECT 'mentorship_due', greatest(n.due_at, x.latest), n.title, NULL, NULL, n.assignment_id, NULL, NULL,
         n.mentorship_id
    FROM mentored n
    CROSS JOIN LATERAL (SELECT max(e.due_at) AS latest
                          FROM institution.deadline_extensions(n.assignment_id) e) x
  UNION ALL
  SELECT 'extension', x.due_at, n.title, NULL, NULL, n.assignment_id, NULL, NULL, n.mentorship_id
    FROM mentored n CROSS JOIN LATERAL (
      SELECT e.due_at,
             row_number() OVER (PARTITION BY coalesce(e.student_id, '00000000-0000-0000-0000-000000000000'::uuid)
                                ORDER BY e.created_at DESC, e.id DESC) AS rn
        FROM institution.deadline_extensions(n.assignment_id) e) x
   WHERE x.rn = 1
  UNION ALL
  SELECT 'late_exception', x.until_at, n.title, NULL, NULL, n.assignment_id, NULL, NULL, n.mentorship_id
    FROM mentored n CROSS JOIN LATERAL (
      SELECT e.until_at,
             row_number() OVER (PARTITION BY e.student_id ORDER BY e.created_at DESC, e.id DESC) AS rn
        FROM institution.late_submission_exceptions(n.assignment_id) e) x
   WHERE x.rn = 1
  UNION ALL
  SELECT 'consultation', x.starts_at, n.title, NULL, x.state, n.assignment_id, NULL, NULL, n.mentorship_id
    FROM documented n CROSS JOIN LATERAL institution.consultation_slot_details(n.document_id) x
   WHERE x.state IN ('requested', 'countered', 'confirmed')
  UNION ALL
  SELECT 'mentorship_milestone', x.due_at, n.title, x.title, NULL, n.assignment_id, NULL, NULL, n.mentorship_id
    FROM documented n CROSS JOIN LATERAL app.read_work_milestones(n.document_id) x
)
SELECT kind, at, to_char(at AT TIME ZONE 'Europe/Zagreb', 'YYYY-MM-DD') AS day, title, label, state,
       assignment_id AS "assignmentId", course_id AS "courseId", course_name AS "courseName",
       mentorship_id AS "mentorshipId"
  FROM (
    SELECT DISTINCT e.kind, e.at, e.title, e.label, e.state, e.assignment_id, e.course_id,
           e.course_name, e.mentorship_id
      FROM events e, bounds b
     WHERE e.at IS NOT NULL AND e.at >= b.lo AND e.at < b.hi
  ) d
 ORDER BY at,
          array_position(ARRAY['assignment_due', 'milestone_due', 'extension', 'late_exception',
                               'consultation', 'mentorship_due', 'mentorship_milestone'], kind),
          assignment_id, label NULLS FIRST, state NULLS FIRST
 LIMIT ${DEADLINE_CALENDAR_MAX_ITEMS + 1}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const uuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const instant = (value: unknown): string | null =>
  value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : null;
const STATES = new Set(["requested", "countered", "confirmed"]);
const EITHER_KINDS = new Set<unknown>(["extension", "late_exception"]);
const MILESTONE_KINDS = new Set<unknown>(["milestone_due", "mentorship_milestone"]);
const MENTORSHIP_KINDS = new Set<unknown>([
  "mentorship_due",
  "consultation",
  "mentorship_milestone",
]);

/** One row as the route sends it, or null when it is not what the statement returns. */
export function deadlineCalendarItemOf(row: Record<string, unknown>): DeadlineCalendarItem | null {
  const { kind, day, title, label, state, assignmentId, courseId, courseName, mentorshipId } = row;
  const at = instant(row.at);
  if (
    !(DEADLINE_CALENDAR_KINDS as readonly unknown[]).includes(kind) ||
    at === null ||
    typeof day !== "string" ||
    dayNumber(day) === null ||
    !text(title) ||
    !uuid(assignmentId)
  ) {
    return null;
  }
  // A label is the milestone title and only that; a state is the slot's and only that.
  if (MILESTONE_KINDS.has(kind) ? !text(label) : label !== null) return null;
  if (kind === "consultation" ? typeof state !== "string" || !STATES.has(state) : state !== null) {
    return null;
  }
  // An item of a mentorship has its mentorship and no course; any other has its course and name.
  // An extension and a late exception may belong to either.
  const ofMentorship =
    MENTORSHIP_KINDS.has(kind) || (EITHER_KINDS.has(kind) && mentorshipId !== null);
  if (ofMentorship) {
    if (!uuid(mentorshipId) || courseId !== null || courseName !== null) return null;
  } else if (mentorshipId !== null || !uuid(courseId) || !text(courseName)) {
    return null;
  }
  return {
    kind: kind as DeadlineCalendarKind,
    at,
    day,
    title,
    label: label as string | null,
    state: state as DeadlineCalendarItem["state"],
    assignmentId,
    courseId: courseId as string | null,
    courseName: courseName as string | null,
    mentorshipId: mentorshipId as string | null,
  };
}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

export function createDeadlineCalendarReader(withActor: WithActor): DeadlineCalendarReader {
  return async (token, { from, to }) => {
    // The statement never runs for a range the contract refuses.
    if (!isDeadlineCalendarRange(from, to)) return { status: "unavailable" };
    let rows: Record<string, unknown>[];
    try {
      rows = await withActor(
        token,
        async (tx) =>
          (await tx.query<Record<string, unknown>>(DEADLINE_CALENDAR_SQL, [from, to])).rows,
      );
    } catch (thrown) {
      const code = codeOf(thrown);
      if (code === "ZD401") return { status: "unauthenticated" };
      return { status: code === "ZD403" ? "forbidden" : "unavailable" };
    }
    if (rows.length > DEADLINE_CALENDAR_MAX_ITEMS) return { status: "unavailable" };
    const items: DeadlineCalendarItem[] = [];
    for (const row of rows) {
      const checked = deadlineCalendarItemOf(row);
      if (checked === null) return { status: "unavailable" };
      items.push(checked);
    }
    return { status: "ok", items };
  };
}
