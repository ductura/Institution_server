import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

// SRV-STU-GRADIVO-SVE srv-stu-gradivo-sve (Ductus#2071; Design Studio proposal 11 Dec 2026 for
// STU-PRETRAGA): every material of every course the caller is an open student member of, in one
// read, so the student's search finds a presentation or literature without opening each course.
// No new migration and no wider policy: the read is institution.student_enrollments()
// (20261221740000) joined with institution.course_weekly_plan (20261221940000), the same relation
// rule as student.course-weekly-plan.get (C-23). A teacher's courses, another student's and
// another institution's are never in the list.

const LowerUuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});

/** Where a file of the weekly plan is downloaded (course.weekly-plan-material.get). */
export const STUDENT_MATERIAL_FILE_URL =
  "^/api/v1/courses/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/weekly-plan/materials/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

/** One presentation or literature of a course's weekly plan. */
export const StudentMaterial = closed({
  materialId: LowerUuid,
  kind: Type.Union([Type.Literal("presentation"), Type.Literal("literature")]),
  title: Type.String({ minLength: 1, maxLength: 200 }),
  /**
   * A link: the teacher's https address. A file: the same-origin path that downloads it
   * (course.weekly-plan-material.get).
   */
  url: Type.Union([
    Type.String({ pattern: "^https://\\S+$", maxLength: 2000 }),
    Type.String({ pattern: STUDENT_MATERIAL_FILE_URL }),
  ]),
});

export const studentMaterialsListGet = defineRoute({
  id: "student.materials.list.get",
  method: "GET",
  path: "/api/v1/student/materials",
  inventory: "app/api/student/materials/route.ts",
  access: "signed_in",
  summary:
    "Every material (presentation or literature, a file or a link) of the weekly plans of the courses the caller is an open student member of, in the session's institution. One entry per enrolled course, in the order of student.enrollments.get (course name, hr collation, then id), also a course without materials; its materials by week number, then oldest first, then by id; removed materials are not listed. A link's url is the teacher's https address, a file's url the same-origin path that downloads it (course.weekly-plan-material.get). A course the caller only teaches, another student's and another institution's are never listed; an empty list when the caller is enrolled in no course. A cross-site request returns 403.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the materials of the caller's courses, possibly none",
      headers: ["cache-control"],
      body: closed({
        courses: Type.Array(
          closed({
            courseId: LowerUuid,
            materials: Type.Array(StudentMaterial, { maxItems: 1800 }),
          }),
        ),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(403, "forbidden"), error(503, "unavailable")],
});

export const studentMaterialsRoutes = [studentMaterialsListGet] as const;
