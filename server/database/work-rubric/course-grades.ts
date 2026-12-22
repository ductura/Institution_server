// SRV-OCJENE-KOLEGIJ-POPIS: the database port of the course list of working grades
// (20261225480000). One withActor transaction over collaboration.read_course_work_grades, which
// decides who may: a teacher of the course, and inside it only the works the caller may read one
// by one. The answer is a closed kind, never a database message or SQLSTATE: ZD401 is
// unauthenticated, ZD403 forbidden (no relation to the course), ZD404 not_found (a course of
// another institution, or none), anything else unavailable. A row of an unexpected shape, two rows
// of one work and more rows than the contract allows are unavailable too. Nothing is computed from
// a grade and the rows keep the database's order (assignment, student, work), never a grade order.
import type { WithActor } from "../index.ts";

import { WORK_GRADES, type WorkGradeValue } from "./grade.ts";

/** The contract's bound (server/contracts/routes/work-rubric.ts, COURSE_WORK_GRADES_MAX). */
export const COURSE_WORK_GRADES_LIMIT = 10_000;

export type CourseWorkGradeRow = {
  readonly assignmentId: string;
  readonly documentId: string;
  readonly studentId: string;
  readonly grade: WorkGradeValue;
  readonly published: boolean;
  readonly recordedAt: string;
};

/** official is always false: the official grade is entered in ISVU. */
export type CourseWorkGrades = {
  readonly official: false;
  readonly grades: readonly CourseWorkGradeRow[];
};

export type CourseWorkGradesRefusal = "unauthenticated" | "forbidden" | "not_found" | "unavailable";

export type CourseWorkGradesResult =
  | { readonly kind: "ok"; readonly value: CourseWorkGrades }
  | { readonly kind: CourseWorkGradesRefusal };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

// LIMIT one past the bound, so a longer answer is seen and refused rather than cut.
const SQL = `SELECT assignment_id AS "assignmentId", document_id AS "documentId", student_id AS "studentId", grade, published, recorded_at AS "recordedAt" FROM collaboration.read_course_work_grades($1::uuid) LIMIT ${COURSE_WORK_GRADES_LIMIT + 1}`;

/** Thrown inside the transaction for an answer of an unexpected shape. */
class Malformed extends Error {}

const refusals = new Map<string, CourseWorkGradesRefusal>([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
]);

function refusal(error: unknown): CourseWorkGradesRefusal {
  try {
    if (error && typeof error === "object" && "code" in error && typeof error.code === "string")
      return refusals.get(error.code) ?? "unavailable";
  } catch {
    // Error objects with inaccessible properties also fail closed.
  }
  return "unavailable";
}

function rowOf(row: Record<string, unknown>): CourseWorkGradeRow {
  const { assignmentId, documentId, studentId, grade, published, recordedAt } = row;
  if (
    typeof assignmentId !== "string" ||
    !UUID.test(assignmentId) ||
    typeof documentId !== "string" ||
    documentId === "" ||
    typeof studentId !== "string" ||
    !UUID.test(studentId) ||
    typeof grade !== "string" ||
    !(WORK_GRADES as readonly string[]).includes(grade) ||
    typeof published !== "boolean" ||
    !(recordedAt instanceof Date) ||
    Number.isNaN(recordedAt.getTime())
  ) {
    throw new Malformed();
  }
  return {
    assignmentId,
    documentId,
    studentId,
    grade: grade as WorkGradeValue,
    published,
    recordedAt: recordedAt.toISOString(),
  };
}

export function createCourseWorkGrades(withActor: WithActor) {
  return {
    /** A teacher of the course: the latest working grade of each work the caller may read. */
    async list(token: string, courseId: string): Promise<CourseWorkGradesResult> {
      try {
        const value = await withActor(token, async (tx) => {
          const { rows } = await tx.query<Record<string, unknown>>(SQL, [courseId]);
          if (rows.length > COURSE_WORK_GRADES_LIMIT) throw new Malformed();
          const grades = rows.map(rowOf);
          const works = new Set(grades.map(({ documentId }) => documentId));
          if (works.size !== grades.length) throw new Malformed();
          return { official: false as const, grades };
        });
        return { kind: "ok", value };
      } catch (error) {
        return { kind: error instanceof Malformed ? "unavailable" : refusal(error) };
      }
    },
  };
}
