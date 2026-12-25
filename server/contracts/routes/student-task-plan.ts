import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// SRV-STU-PLAN (stu-plan-srv): the student's own plan of steps for one assignment, kept on the
// server instead of the browser's localStorage (TasksDesk, WeekDesk), and an automatic plan worked
// backwards from the deadline and a word goal. The plan is a reading and planning aid of the
// student alone: it never moves the deadline, blocks nothing, is no evidence and no grade
// (PRODUCT §5). Identity and institution are never in a request: the session decides. Who may: an
// open student of the assignment's course, or the student of its active mentorship. A teacher, a
// mentor, a student of another course, another
// institution, an unknown and a malformed assignment id all read the same 404.

const UUID = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";
const DAY = "^\\d{4}-\\d{2}-\\d{2}$";
const CODE_POINT = "(?:[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]|[^\\uD800-\\uDFFF])";
const END = "(?![\\s\\S])";

/** At most this many steps in a plan. */
export const TASK_PLAN_MAX_STEPS = 20;
/** A step's text: 1 to this many code points. */
export const TASK_PLAN_STEP_TEXT_MAX = 120;
/** The most steps an automatic plan has. */
export const TASK_PLAN_SUGGESTION_MAX_STEPS = 10;
/** The greatest word goal of an automatic plan (as the writing pace). */
export const TASK_PLAN_WORD_GOAL_MAX = 1_000_000;

/** A version: a canonical decimal string up to 2^63 - 1, never a JSON number. */
const Version = Type.String({ pattern: "^(0|[1-9][0-9]{0,18})$" });
const Day = Type.String({ pattern: DAY });

/** `day` is optional: a step with no planned day has none. */
export const TaskPlanStep = closed({
  /** The device's own id of the step: 1 to 32 of letters, digits, '_' and '-', unique in the plan. */
  id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,32}$" }),
  text: Type.String({ pattern: `^(?:${CODE_POINT}){1,${TASK_PLAN_STEP_TEXT_MAX}}${END}` }),
  done: Type.Boolean(),
  day: Type.Optional(Day),
});

const StepsList = Type.Array(TaskPlanStep, { maxItems: TASK_PLAN_MAX_STEPS });

export const TaskPlan = closed({ steps: StepsList, stateVersion: Version });
export type TaskPlan = Static<typeof TaskPlan>;

export const TaskPlanWrite = closed({ expectedStateVersion: Version, steps: StepsList });

export const TaskPlanSuggestion = Type.Union([
  closed({
    status: Type.Literal("planned"),
    wordGoal: Type.Integer({ minimum: 1, maximum: TASK_PLAN_WORD_GOAL_MAX }),
    today: Day,
    deadlineDay: Day,
    /** In day order; the last is on the deadline day. `words` is the total of the work by the end of that day. */
    steps: Type.Array(
      closed({ day: Day, words: Type.Integer({ minimum: 1, maximum: TASK_PLAN_WORD_GOAL_MAX }) }),
      { minItems: 1, maxItems: TASK_PLAN_SUGGESTION_MAX_STEPS },
    ),
  }),
  closed({ status: Type.Literal("deadline_passed"), today: Day, deadlineDay: Day }),
  closed({ status: Type.Literal("no_goal"), today: Day, deadlineDay: Day }),
]);
export type TaskPlanSuggestion = Static<typeof TaskPlanSuggestion>;

// The text of a published route stays as it is (contracts:breaking); the student of an active
// mentorship may too, docs/contracts/student-task-plan-v1.md.
const OWN =
  "Only the caller's own plan of an assignment of an open student membership: a teacher, a student of another course, another institution, an unknown and a malformed assignment id all read the same 404.";
const PARAMS = closed({ assignmentId: Type.String({ pattern: UUID }) });
const INVENTORY = "app/api/student/assignments/[assignmentId]/plan/route.ts";

export const studentAssignmentPlanGet = defineRoute({
  id: "student.assignment-plan.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/plan",
  inventory: INVENTORY,
  access: "student_enrolled",
  summary: `The caller's own plan of steps for an assignment: {steps, stateVersion}. A step is {id, text, done, day?}: day is the Europe/Zagreb calendar day the student plans to work on it and never moves the deadline. At most ${TASK_PLAN_MAX_STEPS} steps in the student's order; a plan never written is {steps: [], stateVersion: "0"}. stateVersion is a decimal string raised by one with every accepted write. ${OWN}`,
  request: { params: PARAMS },
  responses: [{ status: 200, description: "the plan", body: TaskPlan, headers: ["cache-control"] }],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const studentAssignmentPlanPut = defineRoute({
  id: "student.assignment-plan.put",
  method: "PUT",
  path: "/api/v1/student/assignments/{assignmentId}/plan",
  inventory: INVENTORY,
  access: "student_enrolled",
  summary: `Replaces the whole plan with {expectedStateVersion, steps} (at most ${TASK_PLAN_MAX_STEPS} steps, so an edit, a removal and an emptied plan are one call). Accepted only when the plan is still at expectedStateVersion ("0" for a plan never written); then the version is raised by one. Otherwise 409 conflict with nothing written: read the plan again. A step text is 1 to ${TASK_PLAN_STEP_TEXT_MAX} characters of plain text, not only white space, without control or bidirectional characters; step ids are unique; a day must be a real calendar day. Any other shape is 422 invalid_input. Answers the plan as kept. ${OWN}`,
  request: {
    params: PARAMS,
    contentType: "application/json",
    maxBodyBytes: 16384,
    body: TaskPlanWrite,
  },
  responses: [{ status: 200, description: "the plan as kept", body: TaskPlan }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const studentAssignmentPlanSuggestionGet = defineRoute({
  id: "student.assignment-plan-suggestion.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/plan/suggestion",
  inventory: "app/api/student/assignments/[assignmentId]/plan/suggestion/route.ts",
  access: "student_enrolled",
  summary: `An automatic plan worked backwards from the caller's deadline (an extension when there is one) and a word goal: {status, today, deadlineDay, wordGoal, steps}. wordGoal is the query value (an integer 1 to ${TASK_PLAN_WORD_GOAL_MAX}); without it the assignment's word range is the goal (its minimum, else its maximum). planned: at most ${TASK_PLAN_SUGGESTION_MAX_STEPS} steps in day order, evenly spread over the days from today to the deadline day (both included), the last on the deadline day, each {day, words} with words the total of the work by the end of that day, rising to the goal. deadline_passed: the deadline day is before today, no steps. no_goal: no word goal given and none in the assignment. Days are Europe/Zagreb calendar days. Nothing is written: the student keeps the steps they choose with the plan route. Any query other than wordGoal=1..${TASK_PLAN_WORD_GOAL_MAX} is 422 invalid_input. ${OWN}`,
  request: {
    params: PARAMS,
    query: closed({ wordGoal: Type.Optional(Type.String({ pattern: "^[1-9][0-9]{0,6}$" })) }),
  },
  responses: [
    {
      status: 200,
      description: "the automatic plan",
      body: TaskPlanSuggestion,
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const studentTaskPlanRoutes = [
  studentAssignmentPlanGet,
  studentAssignmentPlanPut,
  studentAssignmentPlanSuggestionGet,
] as const;
