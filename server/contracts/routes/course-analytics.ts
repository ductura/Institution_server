import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// EF-217: the teacher switches an analytic of a course off, and the student
// reads which ones are shown for an assignment. What is off is answered to
// nobody: work.origin-composition, work.origin-shares and work.origin-thresholds
// (every variant) and work.review-flags return 404 and work.autotyper-flag
// returns enabled false, to the teacher and to the student alike. The record
// itself is untouched. The rhythm of typing keeps its own switch
// (input-rhythm.ts) and is only listed for the student. Database:
// app.course_analytics_read, _switch and app.student_assignment_analytics
// (20270101150000).

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });

/** The analytics a teacher switches per course, in the order of every answer. */
const Kind = Type.Union([
  Type.Literal("origin_composition"),
  Type.Literal("review_flags"),
  Type.Literal("autotyper_flag"),
]);
const Shown = Type.Boolean({
  description:
    "whether it is answered at all: false while the teacher has it off, while what it is computed from is off (the review flags from the composition) or while the institution has it off",
});
const CourseAnalytics = closed({
  analytics: Type.Array(
    closed({
      kind: Kind,
      enabled: Type.Boolean({ description: "the teacher's switch, on by default" }),
      shown: Shown,
      changedBy: Type.Union([Type.String({ minLength: 1, maxLength: 511 }), Type.Null()]),
      changedAt: Type.Union([Instant, Type.Null()]),
    }),
    { minItems: 3, maxItems: 3 },
  ),
});

const CourseParams = closed({ courseId: Uuid });
const COURSE_INVENTORY = "app/api/teacher/courses/[courseId]/analytics/route.ts";
const READ_ERRORS = [
  error(401, "unauthorized"),
  error(404, "not_found"),
  error(503, "unavailable"),
];

export const teacherCourseAnalyticsGet = defineRoute({
  id: "teacher.course-analytics.get",
  method: "GET",
  path: "/api/v1/teacher/courses/{courseId}/analytics",
  inventory: COURSE_INVENTORY,
  access: "course_teacher",
  summary:
    "A teacher of the course reads the switch of each analytic of the course, on by default, with who changed it last (the name, when known) and when; both null while nobody has. A student, a teacher of another course, an unknown or a malformed course returns 404.",
  request: { params: CourseParams },
  responses: [{ status: 200, description: "the three analytics", body: CourseAnalytics }],
  errors: READ_ERRORS,
});

export const teacherCourseAnalyticsPut = defineRoute({
  id: "teacher.course-analytics.put",
  method: "PUT",
  path: "/api/v1/teacher/courses/{courseId}/analytics",
  inventory: COURSE_INVENTORY,
  access: "course_teacher",
  summary:
    "Only a teacher of the course switches one analytic off or on for every work of the course, exactly {kind, enabled}. Switching off holds from that moment for the teacher and the student; nothing recorded is deleted. Switching on again is 409 once a student has read or confirmed the notice of an assignment of the course while it was off: what a student agreed to is never widened. The same state again changes nothing. Answers 200 with the three analytics. Every change is recorded in the audit trail in the same transaction. A body that is not exactly this is 422. A student, a teacher of another course, an unknown or a malformed course returns 404.",
  request: {
    params: CourseParams,
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({ kind: Kind, enabled: Type.Boolean() }),
  },
  responses: [{ status: 200, description: "the three analytics", body: CourseAnalytics }],
  errors: [
    ...MUTATION_GUARD,
    ...READ_ERRORS,
    error(409, "conflict"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
  ],
});

export const studentAssignmentAnalyticsGet = defineRoute({
  id: "student.assignment-analytics.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/analytics",
  inventory: "app/api/student/assignments/[assignmentId]/analytics/route.ts",
  access: "student_enrolled",
  summary:
    "The student reads which analytics of an assignment of theirs are shown and which are not, always all four; input_rhythm is whether the rhythm of typing is recorded. A teacher, another student, an unknown or a malformed assignment returns 404.",
  request: { params: closed({ assignmentId: Uuid }) },
  responses: [
    {
      status: 200,
      description: "the four analytics",
      body: closed({
        analytics: Type.Array(
          closed({
            kind: Type.Union([
              Type.Literal("origin_composition"),
              Type.Literal("review_flags"),
              Type.Literal("autotyper_flag"),
              Type.Literal("input_rhythm"),
            ]),
            shown: Type.Boolean(),
          }),
          { minItems: 4, maxItems: 4 },
        ),
      }),
    },
  ],
  errors: READ_ERRORS,
});

export const courseAnalyticsRoutes = [
  teacherCourseAnalyticsGet,
  teacherCourseAnalyticsPut,
  studentAssignmentAnalyticsGet,
] as const;
