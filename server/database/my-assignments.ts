import type { WithActor } from "./with-actor.ts";

export type MyAssignment = {
  assignmentId: string;
  title: string;
  courseId: string;
  courseName: string;
  opensAt: string;
  dueAt: string;
  workState: "not_started" | "in_progress" | "submitted" | "returned";
};

export type MyAssignmentsRead =
  { status: "ok"; assignments: MyAssignment[] } | { status: "unauthenticated" | "unavailable" };

export type MyAssignmentsReader = (token: string) => Promise<MyAssignmentsRead>;

// The course list defines the visible set. The workspace provides the caller's
// document and the live submission. The last *recorded* attempt distinguishes
// a teacher return from a withdrawal. The four evidence tables read under the
// existing owner-and-institution RLS, without widening the session's rights.
// Own work of a member whose team has not started its shared document is
// not_started, as an opening without a start answers; a recorded submission
// and a return keep their own state. Where the work belongs to a team,
// app.my_team_work_state (20261227380500) answers for it before the caller's
// own submissions are compared: those rows are the holder's, not the member's.
export const MY_ASSIGNMENTS_SQL = `SELECT a.assignment_id AS "assignmentId", a.title, a.course_id AS "courseId",
  a.course_name AS "courseName", a.opens_at AS "opensAt",
  coalesce(a.extended_due_at, a.due_at) AS "dueAt",
  CASE
    WHEN w.assignment_id IS NULL OR w.course_id IS DISTINCT FROM a.course_id
      OR w.current_version IS DISTINCT FROM a.current_version
      OR w.opens_at IS DISTINCT FROM a.opens_at
      THEN NULL
    WHEN team.state IS NOT NULL THEN team.state
    WHEN (last.id IS NOT NULL AND last.document_id IS DISTINCT FROM w.document_id)
      OR w.submitted_revision IS DISTINCT FROM
        (CASE WHEN rt.id IS NULL AND wd.id IS NULL THEN last.revision END)
      THEN NULL
    WHEN w.submitted_revision IS NOT NULL THEN 'submitted'
    WHEN w.document_id IS NULL THEN 'not_started'
    WHEN rt.id IS NOT NULL AND wd.id IS NULL THEN 'returned'
    WHEN app.team_document_not_started(a.assignment_id) THEN 'not_started'
    ELSE 'in_progress'
  END AS "workState"
  FROM institution.student_assignments() a
  LEFT JOIN app.student_workspace() w ON w.assignment_id = a.assignment_id
  LEFT JOIN LATERAL (SELECT app.my_team_work_state(a.assignment_id) AS state) team ON true
  LEFT JOIN LATERAL (
    SELECT s.id, s.institution_id, s.principal_id, s.revision, q.document_id
      FROM evidence.submission s
      JOIN evidence.submission_request q
        ON q.id = s.submission_request_id AND q.institution_id = s.institution_id
       AND q.assignment_id = s.assignment_id AND q.principal_id = s.principal_id
     WHERE s.assignment_id = a.assignment_id AND s.institution_id = app.current_institution_id()
       AND s.principal_id = app.current_user_id()
     ORDER BY q.attempt DESC LIMIT 1
  ) last ON true
  LEFT JOIN evidence.submission_return rt
    ON rt.submission_id = last.id AND rt.institution_id = last.institution_id
   AND rt.principal_id = last.principal_id AND rt.assignment_id = a.assignment_id
   AND rt.document_id = last.document_id
  LEFT JOIN evidence.submission_withdrawal wd
    ON wd.submission_id = last.id AND wd.institution_id = last.institution_id
   AND wd.principal_id = last.principal_id AND wd.assignment_id = a.assignment_id
  ORDER BY a.course_name COLLATE "hr-x-icu", a.course_id, coalesce(a.extended_due_at, a.due_at), a.assignment_id`;

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;

function instant(value: unknown): string | null {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) return null;
  const iso = value.toISOString();
  return /^\d{4}-/u.test(iso) ? iso : null;
}

/** One row of MY_ASSIGNMENTS_SQL, or null for anything that is not one. */
export function myAssignmentOf(row: Readonly<Record<string, unknown>>): MyAssignment | null {
  const { assignmentId, title, courseId, courseName, workState } = row;
  const opensAt = instant(row.opensAt);
  const dueAt = instant(row.dueAt);
  if (
    typeof assignmentId !== "string" ||
    !UUID.test(assignmentId) ||
    typeof title !== "string" ||
    title.length === 0 ||
    typeof courseId !== "string" ||
    !UUID.test(courseId) ||
    typeof courseName !== "string" ||
    courseName.length === 0 ||
    opensAt === null ||
    dueAt === null ||
    dueAt < opensAt ||
    (workState !== "not_started" &&
      workState !== "in_progress" &&
      workState !== "submitted" &&
      workState !== "returned")
  ) {
    return null;
  }
  return { assignmentId, title, courseId, courseName, opensAt, dueAt, workState };
}

function unauthenticated(error: unknown): boolean {
  try {
    return typeof error === "object" && error !== null && "code" in error && error.code === "ZD401";
  } catch {
    return false;
  }
}

export function createMyAssignmentsReader(withActor: WithActor): MyAssignmentsReader {
  return async (token) => {
    try {
      const { rows } = await withActor(token, (tx) =>
        tx.query<Record<string, unknown>>(MY_ASSIGNMENTS_SQL),
      );
      const assignments: MyAssignment[] = [];
      const seen = new Set<string>();
      for (const raw of rows) {
        const row = myAssignmentOf(raw);
        if (row === null || seen.has(row.assignmentId)) return { status: "unavailable" };
        seen.add(row.assignmentId);
        assignments.push(row);
      }
      return { status: "ok", assignments };
    } catch (error) {
      return { status: unauthenticated(error) ? "unauthenticated" : "unavailable" };
    }
  };
}
