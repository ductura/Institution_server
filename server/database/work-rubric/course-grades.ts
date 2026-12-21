// SRV-OCJENE-KOLEGIJ-POPIS (Ductus#2077): the working grades already written in one course, for
// its teacher (the ISVU screen and its download). Only the readers a teacher already has: the
// works come from app.assignment_work_activity (the course roster's reader), each grade from
// collaboration.read_work_grade_history, which decides again for every work, so nothing here adds
// a right. A course teacher reads the course, a seminar group teacher the own groups (C-23);
// anyone else, an unknown and a malformed id are the same not_found. An assignment graded
// anonymously (collaboration.anonymous_grading_hides) is left out and named, never shown with
// names. The latest entry is read as the database gives it: no sum, average or order by grade.
//
// The list is one transaction and the grades follow in more, one per GRADE_BATCH works of one
// assignment: read_work_grade_history locks the assignment row, so a long course never holds more
// than one of them, or holds it for the whole read. A refusal or a missing row after the list (the
// right ended, the work was erased) makes the whole read unavailable, never a partial list.
import type { ActorTransaction, WithActor } from "../index.ts";

import { WORK_GRADES, pointsOf, type WorkGradeValue, type WorkPointsValue } from "./grade.ts";

export type CourseWorkGrade = {
  readonly assignmentId: string;
  /** Null for a seminar group teacher, who may not read the assignment row (RLS). */
  readonly assignmentTitle: string | null;
  readonly documentId: string;
  readonly studentId: string;
  /** Both null when the account has no name pair. */
  readonly givenName: string | null;
  readonly familyName: string | null;
  readonly groupName: string | null;
  readonly grade: WorkGradeValue;
  readonly points: WorkPointsValue | null;
  readonly published: boolean;
  readonly recordedAt: string;
};

export type CourseWorkGrades = {
  readonly official: false;
  readonly grades: readonly CourseWorkGrade[];
  readonly anonymousAssignmentIds: readonly string[];
};

export type CourseWorkGradesRead =
  | { readonly kind: "ok"; readonly value: CourseWorkGrades }
  | { readonly kind: "unauthenticated" | "not_found" | "unavailable" };

export const GRADE_BATCH = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

// No row at all is "not a teacher of the course"; a course without a grade is one row without a
// document. The title comes under the ordinary policies of institution.assignment.
const WORKS_SQL = `WITH roster AS MATERIALIZED (
  SELECT * FROM app.teacher_course_students($1::uuid)
), course AS MATERIALIZED (
  SELECT $1::uuid AS id
   WHERE institution.actor_course_role($1::uuid) = 'teacher' OR EXISTS (SELECT 1 FROM roster)
), assignments AS MATERIALIZED (
  SELECT a.assignment_id, collaboration.anonymous_grading_hides(a.assignment_id) AS hidden
    FROM course c CROSS JOIN LATERAL app.teacher_course_assignment_ids(c.id) a
), works AS (
  SELECT a.assignment_id, v.title, act.document_id, r.student_id, r.given_name, r.family_name,
         r.group_name
    FROM (SELECT assignment_id FROM assignments WHERE NOT hidden) a
    CROSS JOIN LATERAL app.assignment_work_activity(a.assignment_id) act
    JOIN roster r ON r.student_id = act.student_id
    LEFT JOIN institution.assignment i ON i.id = a.assignment_id
    LEFT JOIN institution.assignment_version v
      ON v.assignment_id = i.id AND v.version_no = i.current_version
   WHERE act.graded
)
SELECT ARRAY(SELECT h.assignment_id::text FROM assignments h WHERE h.hidden ORDER BY 1) AS hidden,
       w.assignment_id::text AS "assignmentId", w.title, w.document_id AS "documentId",
       w.student_id::text AS "studentId", w.given_name AS "givenName",
       w.family_name AS "familyName", w.group_name AS "groupName"
  FROM course c LEFT JOIN works w ON true
 ORDER BY w.family_name COLLATE "hr-x-icu" NULLS LAST, w.given_name COLLATE "hr-x-icu" NULLS LAST,
          w.student_id, w.assignment_id, w.document_id`;

// The latest entry of each work: the last row of its history, which is in the order of the chain.
const GRADES_SQL = `SELECT t.id AS "documentId", h.grade, h.points::text AS points,
       h.max_points::text AS "maxPoints", h.published, h.recorded_at AS recorded
  FROM unnest($1::text[]) AS t(id)
 CROSS JOIN LATERAL (
   SELECT g.* FROM collaboration.read_work_grade_history(t.id) WITH ORDINALITY AS g
    ORDER BY g.ordinality DESC LIMIT 1
 ) h`;

type Row = Record<string, unknown>;
type Work = Omit<CourseWorkGrade, "grade" | "points" | "published" | "recordedAt">;
type Grade = Pick<CourseWorkGrade, "grade" | "points" | "published" | "recordedAt">;

/** A row of an unexpected shape, or a grade that is gone since the list. */
class Malformed extends Error {}

const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isTextOrNull = (value: unknown): value is string | null => value === null || isText(value);

function workOf(row: Row): Work {
  const { assignmentId, title, documentId, studentId, givenName, familyName, groupName } = row;
  if (
    !isUuid(assignmentId) ||
    !isTextOrNull(title) ||
    !isText(documentId) ||
    !isUuid(studentId) ||
    !isTextOrNull(givenName) ||
    !isTextOrNull(familyName) ||
    (givenName === null) !== (familyName === null) ||
    !isTextOrNull(groupName)
  ) {
    throw new Malformed();
  }
  return {
    assignmentId,
    assignmentTitle: title,
    documentId,
    studentId,
    givenName,
    familyName,
    groupName,
  };
}

function gradeOf(row: Row): Grade {
  const { grade, published, recorded } = row;
  if (
    !(WORK_GRADES as readonly unknown[]).includes(grade) ||
    typeof published !== "boolean" ||
    !(recorded instanceof Date)
  ) {
    throw new Malformed();
  }
  return {
    grade: grade as WorkGradeValue,
    points: pointsOf(row.points, row.maxPoints),
    published,
    recordedAt: recorded.toISOString(),
  };
}

/** The works in batches of one assignment each, at most GRADE_BATCH works. */
export function gradeBatches(works: readonly Work[]): string[][] {
  const perAssignment = new Map<string, string[]>();
  for (const { assignmentId, documentId } of works) {
    const ids = perAssignment.get(assignmentId);
    if (ids === undefined) perAssignment.set(assignmentId, [documentId]);
    else ids.push(documentId);
  }
  return [...perAssignment.values()].flatMap((ids) =>
    Array.from({ length: Math.ceil(ids.length / GRADE_BATCH) }, (_, i) =>
      ids.slice(i * GRADE_BATCH, (i + 1) * GRADE_BATCH),
    ),
  );
}

async function listWorks(tx: ActorTransaction, courseId: string) {
  const { rows } = await tx.query<Row>(WORKS_SQL, [courseId]);
  const first = rows[0];
  if (first === undefined) return null;
  const { hidden } = first;
  if (!Array.isArray(hidden) || !hidden.every(isUuid)) throw new Malformed();
  const works = rows.length === 1 && first.documentId === null ? [] : rows.map(workOf);
  if (new Set(works.map(({ documentId }) => documentId)).size !== works.length) {
    throw new Malformed();
  }
  return { hidden, works };
}

async function readGrades(tx: ActorTransaction, ids: readonly string[]) {
  const { rows } = await tx.query<Row>(GRADES_SQL, [ids]);
  return rows.map((row) => [row.documentId, gradeOf(row)] as const);
}

function codeOf(error: unknown): unknown {
  return error instanceof Error && "code" in error ? error.code : undefined;
}

export function createCourseWorkGrades(withActor: WithActor) {
  return async (token: string, courseId: string): Promise<CourseWorkGradesRead> => {
    const id = courseId.toLowerCase();
    if (!UUID.test(id)) return { kind: "not_found" };
    try {
      const listed = await withActor(token, (tx) => listWorks(tx, id));
      if (listed === null) return { kind: "not_found" };
      const byDocument = new Map<unknown, Grade>();
      for (const batch of gradeBatches(listed.works)) {
        for (const [documentId, grade] of await withActor(token, (tx) => readGrades(tx, batch))) {
          byDocument.set(documentId, grade);
        }
      }
      const grades = listed.works.map((work) => {
        const grade = byDocument.get(work.documentId);
        if (grade === undefined) throw new Malformed();
        return { ...work, ...grade };
      });
      return {
        kind: "ok",
        value: { official: false, grades, anonymousAssignmentIds: listed.hidden },
      };
    } catch (error) {
      return { kind: codeOf(error) === "ZD401" ? "unauthenticated" : "unavailable" };
    }
  };
}
