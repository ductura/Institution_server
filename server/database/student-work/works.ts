import { isExamTermDay, isExamTermName, isExamTermSource } from "../faculty-exam-terms/index.ts";
import type { WithActor } from "../index.ts";
import {
  isGrade,
  pointsOf,
  type WorkGradeValue,
  type WorkPointsValue,
} from "../work-rubric/index.ts";

import { languageOf, StudentWorkRowError } from "./start.ts";

// SRV-1412 (M2.3, DAN-309): the caller's own started works ("Moji radovi").
// One STABLE statement over app.student_workspace() (only the caller's open
// student memberships and own work), with the caller's due time
// (app.student_effective_due_at), the submission state of SRV-20
// (app.my_submission_state) and the language of the work
// (institution.work_language). Of a teacher only the published grade is read. Instants are
// formatted by the database in UTC, never by a driver's time zone.
//
// F4 val 2 #4 (1.6): notice_changed asks whether the notice changed since the
// student last saw it. institution.notice_acknowledgment already keeps the
// version_no of every notice the student confirmed (one row per version,
// written only by acknowledge_notice, for the version current then), so no
// new table is needed: the notice changed when the newest confirmed version
// is older than the current one. The read is SECURITY INVOKER under the
// table's FORCE RLS (a student reads only their own rows), and the subquery
// also names the caller. Never confirmed is false: nothing was seen that could
// have changed, and a work only exists after the current notice of its start
// was confirmed (open_student_work refuses before). institution.notice_read
// keeps no version (only the first read_at), so it adds nothing here.
// after_deadline is the recorded submission's own flag (requested after the
// due time then); null while no submission is recorded.
//
// SRV-ED-ROK-FAKULTETA: the faculty's nearest exam term that has not passed
// (institution.student_nearest_faculty_exam_term, a definer that answers only
// a student of the own institution) is joined once; no row is null.
//
// The published grade comes from collaboration.read_work_grade, the function of
// student.work-grade.get, which answers published entries only. It refuses
// (ZD403) everyone but the student who holds the work, and a practice work, and
// one refusal would take the whole list away. So it is asked only where it
// answers: grade_told is false for the shared document another member of the team
// holds, and a practice work is never graded. CASE keeps the call from running
// before its condition. OFFSET 0 keeps the planner from reading the assignments first:
// with none visible it would never call app.student_workspace(), whose refusal (ZD401)
// ends a signed-out session, and the answer would be an empty list instead of 401.
const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const iso = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', ${ISO})`;
const WORKS_SQL = `SELECT w.document_id, w.assignment_id::text AS assignment_id, w.title,
       w.course_id::text AS course_id, w.course_name, w.academic_year,
       ${iso("coalesce(app.student_effective_due_at(w.assignment_id), w.due_at)")} AS due_at,
       w.server_revision::text AS revision, s.state, ${iso("s.requested_at")} AS requested_at,
       institution.work_language(w.assignment_id, app.current_user_id()) AS language,
       coalesce((SELECT max(n.version_no) FROM institution.notice_acknowledgment n
                  WHERE n.assignment_id = w.assignment_id AND n.student_id = app.current_user_id())
                < w.current_version, false) AS notice_changed,
       w.after_deadline,
       t.name AS exam_term_name, to_char(t.starts_on, 'YYYY-MM-DD') AS exam_term_starts_on,
       t.source_url AS exam_term_source,
       h.told AS grade_told,
       CASE WHEN h.told AND NOT h.is_practice THEN (
         SELECT jsonb_build_object('grade', g.grade, 'points', g.points::text,
                  'maxPoints', g.max_points::text, 'publishedAt', ${iso("g.published_at")})
           FROM collaboration.read_work_grade(w.document_id) WITH ORDINALITY AS g
          ORDER BY g.ordinality DESC LIMIT 1) END AS published_grade
  FROM app.student_workspace() w
  LEFT JOIN LATERAL app.my_submission_state(w.assignment_id) s ON true
  LEFT JOIN institution.student_nearest_faculty_exam_term() t ON true
 CROSS JOIN LATERAL (
   SELECT a.is_practice,
          EXISTS (SELECT 1 FROM evidence.document d
                   WHERE d.id = w.document_id AND d.principal_id = app.current_user_id())
          AND institution.actor_assignment_role(a.id) IS NOT DISTINCT FROM 'student' AS told
     FROM institution.assignment a WHERE a.id = w.assignment_id
   OFFSET 0
 ) h
 WHERE w.document_id IS NOT NULL`;

export type StudentWorkRow = {
  readonly workId: string;
  readonly assignmentId: string;
  readonly assignmentTitle: string;
  readonly courseId: string;
  readonly courseName: string;
  readonly academicYear: string;
  readonly dueAt: string;
  readonly state: "in_progress" | "submitted";
  readonly revision: number;
  readonly submittedAt: string | null;
  readonly language: "hr" | "en";
  /** The current notice is newer than the newest one the student confirmed. */
  readonly noticeChangedSinceSeen: boolean;
  /** Present once a submission is recorded: it was asked for after the due time. */
  readonly afterDeadline?: boolean;
  /** The faculty's nearest exam term that has not passed, with its source; null when none. */
  readonly facultyExamTerm: FacultyExamTermRow | null;
  /** The latest published grade, null while none is; absent where another member holds the work. */
  readonly publishedGrade?: PublishedGradeRow | null;
};

export type PublishedGradeRow = {
  readonly official: false;
  readonly grade: WorkGradeValue;
  readonly points: WorkPointsValue | null;
  readonly publishedAt: string;
};

export type FacultyExamTermRow = {
  readonly name: string;
  readonly startsOn: string;
  readonly sourceUrl: string;
};

const own = (row: object, key: string): unknown =>
  Object.hasOwn(row, key) ? (row as Record<string, unknown>)[key] : undefined;

function text(row: object, key: string): string {
  const value = own(row, key);
  if (typeof value !== "string" || value === "") throw new StudentWorkRowError(key);
  return value;
}

function revisionOf(value: unknown): number {
  const n =
    typeof value === "string" && /^(0|[1-9][0-9]{0,15})$/u.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(n)) throw new StudentWorkRowError("revision");
  return n;
}

export function workOf(row: unknown): StudentWorkRow {
  if (typeof row !== "object" || row === null) throw new StudentWorkRowError("row");
  const submission = own(row, "state");
  const requestedAt = own(row, "requested_at");
  let state: StudentWorkRow["state"];
  let submittedAt: string | null;
  if (submission === "none") {
    state = "in_progress";
    submittedAt = null;
  } else if (
    (submission === "ceka" || submission === "potvrdeno") &&
    typeof requestedAt === "string"
  ) {
    state = "submitted";
    submittedAt = requestedAt;
  } else {
    throw new StudentWorkRowError("submission");
  }
  return {
    workId: text(row, "document_id"),
    assignmentId: text(row, "assignment_id"),
    assignmentTitle: text(row, "title"),
    courseId: text(row, "course_id"),
    courseName: text(row, "course_name"),
    academicYear: text(row, "academic_year"),
    dueAt: text(row, "due_at"),
    state,
    revision: revisionOf(own(row, "revision")),
    submittedAt,
    language: languageOf(own(row, "language")),
    noticeChangedSinceSeen: flag(row, "notice_changed"),
    ...afterDeadlineOf(own(row, "after_deadline")),
    facultyExamTerm: examTermOf(row),
    ...publishedGradeOf(flag(row, "grade_told"), own(row, "published_grade")),
  };
}

function flag(row: object, key: string): boolean {
  const value = own(row, key);
  if (typeof value !== "boolean") throw new StudentWorkRowError(key);
  return value;
}

/** All three columns or none: a term with its source, or no term. */
function examTermOf(row: object): FacultyExamTermRow | null {
  const name = own(row, "exam_term_name");
  const startsOn = own(row, "exam_term_starts_on");
  const sourceUrl = own(row, "exam_term_source");
  if (name === null && startsOn === null && sourceUrl === null) return null;
  if (!isExamTermName(name) || !isExamTermDay(startsOn) || !isExamTermSource(sourceUrl)) {
    throw new StudentWorkRowError("exam_term");
  }
  return { name, startsOn, sourceUrl };
}

function publishedGradeOf(
  told: boolean,
  value: unknown,
): { publishedGrade?: PublishedGradeRow | null } {
  if (value === null) return told ? { publishedGrade: null } : {};
  if (!told || typeof value !== "object") throw new StudentWorkRowError("published_grade");
  const grade = own(value, "grade");
  if (!isGrade(grade)) throw new StudentWorkRowError("published_grade");
  const points = pointsOf(own(value, "points"), own(value, "maxPoints"));
  const publishedAt = text(value, "publishedAt");
  return { publishedGrade: { official: false, grade, points, publishedAt } };
}

function afterDeadlineOf(value: unknown): { afterDeadline?: boolean } {
  if (value === null) return {};
  if (typeof value !== "boolean") throw new StudentWorkRowError("after_deadline");
  return { afterDeadline: value };
}

/** By due time, then assignment id, then work id; one work per assignment. */
export function worksOf(rows: unknown): StudentWorkRow[] {
  if (!Array.isArray(rows)) throw new StudentWorkRowError("rows");
  const works = rows.map(workOf);
  const assignments = new Set(works.map((work) => work.assignmentId));
  if (assignments.size !== works.length) throw new StudentWorkRowError("duplicate assignment");
  const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return works.sort(
    (a, b) =>
      order(a.dueAt, b.dueAt) || order(a.assignmentId, b.assignmentId) || order(a.workId, b.workId),
  );
}

export function createStudentWorksReader(withActor: WithActor) {
  return {
    /** The caller's own started works; possibly none. */
    works: (token: string): Promise<StudentWorkRow[]> =>
      withActor(token, async (tx) => worksOf((await tx.query(WORKS_SQL, [])).rows)),
  };
}
