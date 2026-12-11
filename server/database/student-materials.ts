import type { WithActor } from "./with-actor.ts";

// SRV-STU-GRADIVO-SVE (Ductus#2071): every material of the weekly plans of the caller's courses,
// for the student's search (contract student.materials.list.get). No new migration and no wider
// policy (C-23): the courses are institution.student_enrollments() (20261221740000), the caller's
// open student memberships in the session's institution, and each plan is
// institution.course_weekly_plan (20261221940000), which decides the relation itself and answers
// it. Every row must say 'student'; any other relation, a row of any other form, a course twice
// or a material twice makes the whole read unavailable, never a shorter list. ZD401 (no live
// session) is unauthorized.
export const STUDENT_MATERIALS_SQL = `
  SELECT e.course_id AS "courseId", p.relation, p.weeks
    FROM institution.student_enrollments() WITH ORDINALITY e
    CROSS JOIN LATERAL institution.course_weekly_plan(e.course_id) p
   ORDER BY e.ordinality
`;

export type StudentMaterialKind = "presentation" | "literature";

export type StudentMaterial = {
  readonly materialId: string;
  readonly kind: StudentMaterialKind;
  readonly title: string;
  /** A link's https address, or the same-origin path that downloads a file. */
  readonly url: string;
};

export type StudentCourseMaterials = {
  readonly courseId: string;
  readonly materials: readonly StudentMaterial[];
};

export type StudentMaterialsRead =
  | { readonly kind: "ok"; readonly courses: readonly StudentCourseMaterials[] }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "unavailable" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const LINK = /^https:\/\/\S+$/u;

type Row = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Row =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The path of course.weekly-plan-material.get for a file of the course's plan. */
export const materialFileUrl = (courseId: string, materialId: string): string =>
  `/api/v1/courses/${courseId}/weekly-plan/materials/${materialId}`;

/** One material of the plan as the student list shows it; null for any other form. */
function materialOf(courseId: string, value: unknown): StudentMaterial | null {
  if (!isRecord(value)) return null;
  const { materialId, kind, title, url, fileName } = value;
  if (
    typeof materialId !== "string" ||
    !UUID.test(materialId) ||
    (kind !== "presentation" && kind !== "literature") ||
    typeof title !== "string" ||
    title.length === 0
  ) {
    return null;
  }
  // A link has its url and no file; a file has its name and no url (the plan's rule).
  if (typeof url === "string" && fileName === null && LINK.test(url)) {
    return { materialId, kind, title, url };
  }
  if (url === null && typeof fileName === "string" && fileName.length > 0) {
    return { materialId, kind, title, url: materialFileUrl(courseId, materialId) };
  }
  return null;
}

/** The materials of one course, by week number and then as the plan orders them; null if malformed. */
function courseOf(row: Row, seen: Set<string>): StudentCourseMaterials | null {
  const { courseId, relation, weeks } = row;
  if (typeof courseId !== "string" || !UUID.test(courseId) || relation !== "student") return null;
  if (!Array.isArray(weeks)) return null;
  const materials: StudentMaterial[] = [];
  let lastWeek = 0;
  for (const week of weeks as unknown[]) {
    if (!isRecord(week) || !Array.isArray(week.materials)) return null;
    const number = week.weekNumber;
    if (typeof number !== "number" || !Number.isInteger(number) || number <= lastWeek) return null;
    lastWeek = number;
    for (const value of week.materials as unknown[]) {
      const material = materialOf(courseId, value);
      if (material === null || seen.has(material.materialId)) return null;
      seen.add(material.materialId);
      materials.push(material);
    }
  }
  return { courseId, materials };
}

function sqlState(error: unknown): unknown {
  try {
    return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

/** The materials of the caller's courses (contract student.materials.list.get). */
export async function readStudentMaterials(
  withActor: WithActor,
  token: string,
): Promise<StudentMaterialsRead> {
  let rows: readonly Row[];
  try {
    ({ rows } = await withActor(token, (tx) =>
      tx.query<Record<string, unknown>>(STUDENT_MATERIALS_SQL),
    ));
  } catch (error) {
    return { kind: sqlState(error) === "ZD401" ? "unauthorized" : "unavailable" };
  }
  const courses: StudentCourseMaterials[] = [];
  const courseIds = new Set<string>();
  const materialIds = new Set<string>();
  for (const row of rows) {
    const course = courseOf(row, materialIds);
    if (course === null || courseIds.has(course.courseId)) return { kind: "unavailable" };
    courseIds.add(course.courseId);
    courses.push(course);
  }
  return { kind: "ok", courses };
}
