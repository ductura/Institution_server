import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// 5-M21-SRV (MASTER-5): the rule of an assignment about a submission after its
// deadline: whether it is allowed and what follows from it, in the teacher's
// own words, with the time since which the students see it. The text is only
// shown and never applied, the teacher decides; a deduction the teacher switches on
// is a setting of its own (OC-45, points-rule.ts).
// Routes of their own: a new member of the late-submission routes would be a
// major release of @ductura/contracts (scripts/release/README.md); they stay
// as they are and read and write the same boolean. Database:
// institution.set_assignment_late_rule, app.my_assignment_late_rule,
// app.teacher_assignment_late_rule (20261231040000).

// The other half: a submission made after its deadline, with how late it was and
// the rule that stood at that deadline (20261231050000:
// app.my_late_submissions, app.teacher_late_submissions).

/** The longest consequence, in characters, as the check of the column. */
const LATE_CONSEQUENCE_MAX = 1000;

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
const Consequence = Type.Union([
  Type.String({ minLength: 1, maxLength: LATE_CONSEQUENCE_MAX }),
  Type.Null(),
]);
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const LateRule = closed({
  lateSubmissionAllowed: Type.Boolean(),
  consequence: Consequence,
  setAt: Instant,
});

/** The rule at the submission's own deadline; null when none was recorded by then. */
const RuleThen = Type.Union([LateRule, Type.Null()]);
const LateSubmission = closed({
  submissionId: Uuid,
  attempt: Type.Integer({ minimum: 1 }),
  requestedAt: Instant,
  /** The deadline that held for this submission, an extension included. */
  dueAt: Instant,
  /** Whole seconds, rounded up. */
  lateBySeconds: Type.Integer({ minimum: 1 }),
  rule: RuleThen,
});
const LateSubmissions = Type.Array(LateSubmission, { maxItems: 1000 });

const answer = {
  status: 200,
  description: "the rule in force and since when",
  body: LateRule,
  headers: ["cache-control"],
} as const;

export const teacherAssignmentLateRulePut = defineRoute({
  id: "teacher.assignment-late-rule.put",
  method: "PUT",
  path: "/api/v1/teacher/assignments/{assignmentId}/late-rule",
  inventory: "app/api/teacher/assignments/[assignmentId]/late-rule/route.ts",
  access: "course_teacher",
  summary:
    "The teacher of the assignment sets its rule about a submission after the deadline, exactly {lateSubmissionAllowed, consequence}: whether it is allowed and what follows from it, at most 1000 characters or null. The text is shown to the students and never applied; no points are counted or taken. It may change after publication; the rule in force again changes nothing and keeps its setAt. The text is trimmed; one without a visible character, or a body that is not exactly this, is 422. A student, another teacher, an unknown or a malformed assignment returns 404.",
  request: {
    params: closed({ assignmentId: Uuid }),
    contentType: "application/json",
    maxBodyBytes: 8_192,
    body: closed({ lateSubmissionAllowed: Type.Boolean(), consequence: Consequence }),
  },
  responses: [answer],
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

export const teacherAssignmentLateRuleGet = defineRoute({
  id: "teacher.assignment-late-rule.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/late-rule",
  inventory: "app/api/teacher/assignments/[assignmentId]/late-rule/route.ts",
  access: "course_teacher",
  summary:
    "The rule of the assignment about a submission after its deadline, as its students read it, for the teacher of the assignment. setAt is the time since which this rule stands; for an assignment older than the record it is the time the record began. A student, another teacher, an unknown or a malformed assignment id returns 404.",
  request: { params: closed({ assignmentId: Type.String({ minLength: 1 }) }) },
  responses: [answer],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const studentAssignmentLateRuleGet = defineRoute({
  id: "student.assignment-late-rule.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/late-rule",
  inventory: "app/api/student/assignments/[assignmentId]/late-rule/route.ts",
  access: "student_enrolled",
  summary:
    "The rule of the assignment about a submission after its deadline: whether it is allowed, what follows from it in the teacher's words, and since when it stands; for a student of the assignment. An inaccessible, unknown or malformed assignment id returns 404.",
  request: { params: closed({ assignmentId: Type.String({ minLength: 1 }) }) },
  responses: [answer],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherLateSubmissionsGet = defineRoute({
  id: "teacher.late-submissions.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/students/{studentId}/late-submissions",
  inventory:
    "app/api/teacher/assignments/[assignmentId]/students/[studentId]/late-submissions/route.ts",
  access: "course_teacher",
  summary:
    "One student's submissions made after the deadline that held for them, by attempt, for a reader of the work: how late each was and the rule that stood at that deadline, since when. The rule is null when none was recorded by then; one set after the deadline is never given as that rule. Only shown: no points are counted or taken, the teacher decides. While the names of the assignment are hidden only withheld true is answered, whether anything was late or not: a late submission would point to its student. Empty when nothing was late. An inaccessible, unknown or malformed id returns 404.",
  request: {
    params: closed({
      assignmentId: Type.String({ minLength: 1 }),
      studentId: Type.String({ minLength: 1 }),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the late submissions, possibly none",
      body: Type.Union([
        closed({ withheld: Type.Literal(false), submissions: LateSubmissions }),
        closed({ withheld: Type.Literal(true) }),
      ]),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const studentLateSubmissionsGet = defineRoute({
  id: "student.late-submissions.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/late-submissions",
  inventory: "app/api/student/assignments/[assignmentId]/late-submissions/route.ts",
  access: "student_enrolled",
  summary:
    "The caller's own submissions of the assignment made after the deadline that held for them, by attempt, exactly as teacher.late-submissions.get gives them to the teacher; a team's for its current members. Empty when nothing was late. An inaccessible, unknown or malformed assignment id returns 404.",
  request: { params: closed({ assignmentId: Type.String({ minLength: 1 }) }) },
  responses: [
    {
      status: 200,
      description: "the late submissions, possibly none",
      body: closed({ submissions: LateSubmissions }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const lateRuleRoutes = [
  teacherAssignmentLateRulePut,
  teacherAssignmentLateRuleGet,
  studentAssignmentLateRuleGet,
  teacherLateSubmissionsGet,
  studentLateSubmissionsGet,
] as const;
