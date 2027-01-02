import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// OC-9 and OC-45 (Daniel, 2 January 2027): two settings of an assignment, both off
// until its teacher switches them on. sumPoints adds the points of the levels the
// teacher marked (OC-4); lateDeduction is what the teacher takes from a late
// submission, a percent per day begun or a percent after a threshold. The teacher
// reads the sum and the account of the deduction on one work; the students read the
// late rule before they submit. Nothing becomes a grade by itself: the teacher
// writes and publishes it (teacher.work-grade.post), and a grade already published
// does not change with a setting. Database: migration 20270102250000.

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
/** As the work id of work-rubric.ts. */
const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)(?![\\s\\S])`,
});
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const Percent = Type.Integer({ minimum: 1, maximum: 100 });
/** At most 12 criteria of at most 1000 points each. */
const Points = Type.Number({ minimum: 0, maximum: 12_000 });
const CriterionIds = Type.Array(Type.String({ pattern: "^[a-z0-9][a-z0-9_-]{0,31}$" }), {
  maxItems: 12,
});

const Deduction = Type.Union([
  /** percent for every day begun, never more than 100 together. */
  closed({ kind: Type.Literal("per_day"), percent: Percent }),
  /** percent once, when the submission is later than afterHours; 0 is any lateness. */
  closed({
    kind: Type.Literal("threshold"),
    afterHours: Type.Integer({ minimum: 0, maximum: 720 }),
    percent: Percent,
  }),
]);
const LateDeduction = Type.Union([Deduction, Type.Null()]);
/** Since when the late rule stands as it is; null while none was ever set. */
const LateDeductionSetAt = Type.Union([Instant, Type.Null()]);

const teacherAnswer = {
  status: 200,
  description: "the two settings in force",
  body: closed({
    sumPoints: Type.Boolean(),
    lateDeduction: LateDeduction,
    lateDeductionSetAt: LateDeductionSetAt,
  }),
  headers: ["cache-control"],
} as const;
const READ_ERRORS = [
  error(401, "unauthorized"),
  error(404, "not_found"),
  error(503, "unavailable"),
] as const;

export const teacherAssignmentPointsRulePut = defineRoute({
  id: "teacher.assignment-points-rule.put",
  method: "PUT",
  path: "/api/v1/teacher/assignments/{assignmentId}/points-rule",
  inventory: "app/api/teacher/assignments/[assignmentId]/points-rule/route.ts",
  access: "course_teacher",
  summary:
    "The teacher of the assignment sets its two settings about points, exactly {sumPoints, lateDeduction}; both are off until then. sumPoints true adds the points of the levels the teacher marked. lateDeduction is null, {kind: per_day, percent} for every day begun, or {kind: threshold, afterHours, percent} once after so many hours, percent 1 to 100 and afterHours 0 to 720. It applies to deadlines that come after it is set, never back. No grade is written, published or changed by it. The settings in force again change nothing and keep lateDeductionSetAt. A practice assignment takes neither: 422, as for a body that is not exactly this. A student, another teacher, an unknown or a malformed assignment returns 404.",
  request: {
    params: closed({ assignmentId: Uuid }),
    contentType: "application/json",
    maxBodyBytes: 1_024,
    body: closed({ sumPoints: Type.Boolean(), lateDeduction: LateDeduction }),
  },
  responses: [teacherAnswer],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const teacherAssignmentPointsRuleGet = defineRoute({
  id: "teacher.assignment-points-rule.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/points-rule",
  inventory: "app/api/teacher/assignments/[assignmentId]/points-rule/route.ts",
  access: "course_teacher",
  summary:
    "The two settings of the assignment about points, for its teacher: whether the points are added and what a late submission loses, with the time since which the late rule stands; false, null and null while nothing was set. A student, another teacher, an unknown or a malformed assignment id returns 404.",
  request: { params: closed({ assignmentId: Type.String({ minLength: 1 }) }) },
  responses: [teacherAnswer],
  errors: READ_ERRORS,
});

export const studentAssignmentPointsRuleGet = defineRoute({
  id: "student.assignment-points-rule.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/points-rule",
  inventory: "app/api/student/assignments/[assignmentId]/points-rule/route.ts",
  access: "student_enrolled",
  summary:
    "What a late submission loses on the assignment, as its teacher set it and since when, for a student of it, before and after the submission; null while there is no such rule. Whether the teacher adds the points is not in the answer. An inaccessible, unknown or malformed assignment id returns 404.",
  request: { params: closed({ assignmentId: Type.String({ minLength: 1 }) }) },
  responses: [
    {
      status: 200,
      description: "the late rule in force, or null",
      body: closed({ lateDeduction: LateDeduction, lateDeductionSetAt: LateDeductionSetAt }),
      headers: ["cache-control"],
    },
  ],
  errors: READ_ERRORS,
});

const Sum = closed({
  /** The rubric version the marks and the points belong to. */
  rubricVersion: Type.Integer({ minimum: 1, maximum: 2_147_483_647 }),
  points: Points,
  max: Points,
  /** Criteria with points the teacher has not marked yet: the sum is not whole. */
  missing: CriterionIds,
  /** Criteria without points, which the sum leaves out. */
  unscored: CriterionIds,
});
const Proposal = closed({
  percent: Type.Integer({ minimum: 0, maximum: 100 }),
  /** The whole sum, and what is left of it; both null while there is no whole sum. */
  points: Type.Union([Points, Type.Null()]),
  pointsAfter: Type.Union([Points, Type.Null()]),
});
const LateSubmission = closed({
  submissionId: Uuid,
  attempt: Type.Integer({ minimum: 1 }),
  requestedAt: Instant,
  /** The deadline that held for this submission, an extension included. */
  dueAt: Instant,
  /** Whole seconds, rounded up. */
  lateBySeconds: Type.Integer({ minimum: 1 }),
  /** The late rule that stood at dueAt; null when there was none. */
  rule: Type.Union([closed({ deduction: Deduction, setAt: Instant }), Type.Null()]),
  /** What that rule gives; null without a rule. */
  proposal: Type.Union([Proposal, Type.Null()]),
});

export const teacherWorkPointsGet = defineRoute({
  id: "teacher.work-points.get",
  method: "GET",
  path: "/api/v1/teacher/works/{documentId}/points",
  inventory: "app/api/teacher/works/[documentId]/points/route.ts",
  access: "course_teacher",
  summary:
    "The sum of the caller's own marks on one work and the account of a late submission, for a teacher of the work. sum is null while the assignment does not add points or no criterion has any; otherwise the points of the marked levels in the latest rubric version, the most there can be, the criteria still without a mark and those without points; weights are not used. late gives every submission made after its deadline with how late it was, the rule that stood at that deadline and what it gives: the percent and, for a whole sum, the points before and after. While the names of the assignment are hidden late is only withheld true, whether anything was late or not. It is an account, never a grade: nothing is saved, and the teacher writes and publishes the grade. A student, another teacher and an unknown work read the same 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the sum and the account of lateness",
      body: closed({
        sum: Type.Union([Sum, Type.Null()]),
        late: Type.Union([
          closed({
            withheld: Type.Literal(false),
            submissions: Type.Array(LateSubmission, { maxItems: 1000 }),
          }),
          closed({ withheld: Type.Literal(true) }),
        ]),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: READ_ERRORS,
});

export const pointsRuleRoutes = [
  teacherAssignmentPointsRulePut,
  teacherAssignmentPointsRuleGet,
  studentAssignmentPointsRuleGet,
  teacherWorkPointsGet,
] as const;
