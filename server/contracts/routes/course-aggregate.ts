import { Type, type Static, type TSchema } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

export const CourseAggregateParams = closed({
  id: Type.String({
    pattern: "^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}(?![\\s\\S])",
  }),
});

const Count = Type.Integer({ minimum: 0 });
// Group insights: only sums, never a person, a ranking or a score. Each block is
// either published whole or replaced by `suppressed` (a nonempty cell below five).
const Suppressible = <T extends TSchema>(shape: T) =>
  Type.Union([closed({ status: Type.Literal("suppressed") }), shape]);
// Timing and the share of "revision requested" use the latest submission of a
// milestone (a resubmission after a revision request replaces the earlier time)
// and the current state of the revision request, not its history.
const MilestoneInsight = closed({
  // Assignment of the milestone: positions repeat between assignments.
  assignmentId: Type.String({
    pattern: "^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![\\s\\S])",
  }),
  position: Type.Integer({ minimum: 1 }),
  title: Type.String({ minLength: 1, maxLength: 200 }),
  timing: Suppressible(
    closed({
      status: Type.Literal("available"),
      onTime: Count,
      late: Count,
      notSubmitted: Count,
    }),
  ),
  revision: Suppressible(
    closed({ status: Type.Literal("available"), students: Count, ofStudents: Count }),
  ),
});
const CourseInsights = closed({
  // Milestones in the order the teacher set them, not sorted by any count.
  milestones: Type.Array(MilestoneInsight, { maxItems: 500 }),
  // When submitted milestones were sent, relative to their due time.
  timeDistribution: Suppressible(
    closed({
      status: Type.Literal("available"),
      earlier: Count,
      lastTwoDays: Count,
      afterDue: Count,
    }),
  ),
});
const CourseAggregate = Type.Union([
  closed({ status: Type.Literal("suppressed") }),
  closed({
    status: Type.Literal("available"),
    started: Count,
    submitted: Count,
    stages: closed({ notStarted: Count, inProgress: Count, submitted: Count }),
    insights: Type.Optional(CourseInsights),
  }),
]);
export type CourseAggregate = Static<typeof CourseAggregate>;

export const courseAggregateGet = defineRoute({
  id: "course.aggregate.get",
  method: "GET",
  path: "/api/v1/courses/{id}/aggregate",
  inventory: "app/api/courses/[id]/aggregate/route.ts",
  access: "course_teacher",
  summary:
    "Whole-course snapshot for a course teacher. A student counts once at the furthest work stage. Started includes submitted. Suppresses all counts for fewer than five students, incomplete course access, or any nonempty stage below five. No filters.",
  request: { params: CourseAggregateParams, query: Type.Object({}, { maxProperties: 0 }) },
  responses: [{ status: 200, description: "aggregate or suppressed", body: CourseAggregate }],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});
