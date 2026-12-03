import type { WithActor } from "../../database/index.ts";

// SRV-STUDENT-KOLEGIJI (Ductus#2063): the caller's open student memberships,
// with or without an assignment, over institution.student_enrollments()
// (20261221420000). Who asks and the institution come only from the session;
// the function raises ZD401 without a live one. The list is never partial:
// a row of any other form, or a course twice, makes the whole read unavailable.
const SELECT_ENROLLMENTS = `
  SELECT e.course_id AS "courseId", e.course_name AS "courseName",
         e.academic_year AS "academicYear", e.group_id AS "groupId",
         e.group_name AS "groupName", e.enrolled_at AS "enrolledAt"
    FROM institution.student_enrollments() e
`;

export type StudentEnrollment = {
  courseId: string;
  courseName: string;
  academicYear: string;
  group: { id: string; name: string } | null;
  enrolledAt: string;
};

export type StudentEnrollmentsRead =
  | { kind: "ok"; enrollments: StudentEnrollment[] }
  | { kind: "unauthorized" }
  | { kind: "unavailable" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const ACADEMIC_YEAR = /^\d{4}\/\d{4}$/u;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

function instant(value: unknown): string | null {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return null;
  const iso = value.toISOString();
  return INSTANT.test(iso) ? iso : null;
}

function enrollmentOf(row: Readonly<Record<string, unknown>>): StudentEnrollment | null {
  const { courseId, courseName, academicYear, groupId, groupName } = row;
  const enrolledAt = instant(row.enrolledAt);
  if (
    typeof courseId !== "string" ||
    !UUID.test(courseId) ||
    typeof courseName !== "string" ||
    courseName.length === 0 ||
    typeof academicYear !== "string" ||
    !ACADEMIC_YEAR.test(academicYear) ||
    enrolledAt === null
  ) {
    return null;
  }
  if (groupId === null && groupName === null) {
    return { courseId, courseName, academicYear, group: null, enrolledAt };
  }
  if (
    typeof groupId !== "string" ||
    !UUID.test(groupId) ||
    typeof groupName !== "string" ||
    groupName.length === 0
  ) {
    return null;
  }
  return {
    courseId,
    courseName,
    academicYear,
    group: { id: groupId, name: groupName },
    enrolledAt,
  };
}

function sqlState(error: unknown): unknown {
  try {
    return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The caller's enrolments (contract student.enrollments.get). ZD401 is
 * unauthorized; any other failure and any row the read cannot vouch for is
 * unavailable, never a shorter list.
 */
export async function readStudentEnrollments(
  withActor: WithActor,
  token: string,
): Promise<StudentEnrollmentsRead> {
  let rows: readonly Readonly<Record<string, unknown>>[];
  try {
    ({ rows } = await withActor(token, (tx) =>
      tx.query<Record<string, unknown>>(SELECT_ENROLLMENTS),
    ));
  } catch (error) {
    return { kind: sqlState(error) === "ZD401" ? "unauthorized" : "unavailable" };
  }
  const enrollments: StudentEnrollment[] = [];
  const seen = new Set<string>();
  for (const raw of rows) {
    const enrollment = enrollmentOf(raw);
    if (enrollment === null || seen.has(enrollment.courseId)) return { kind: "unavailable" };
    seen.add(enrollment.courseId);
    enrollments.push(enrollment);
  }
  return { kind: "ok", enrollments };
}
