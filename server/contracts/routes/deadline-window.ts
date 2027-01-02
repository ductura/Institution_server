import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// OC-308: the same window after the deadline for everyone. A submission made in
// it is in time for every student and team alike, whether or not a late one is
// allowed. The deadline itself stays what it is on every other route; the
// submission pins the end of the window as its dueAt. Database:
// institution.set_assignment_deadline_window, app.my_assignment_deadline_window,
// app.teacher_assignment_deadline_window (20270102270000).

/** The longest window, in hours (14 days), as the check of the column. */
const DEADLINE_WINDOW_MAX_HOURS = 336;

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const Hours = Type.Union([
  Type.Integer({ minimum: 1, maximum: DEADLINE_WINDOW_MAX_HOURS }),
  Type.Null(),
]);
const DeadlineWindow = closed({
  windowHours: Hours,
  /** The deadline the window starts from. */
  dueAt: Instant,
  /** The end of the window; null without one. */
  closesAt: Type.Union([Instant, Type.Null()]),
  /** Since when this stands; null when a window was never set. */
  setAt: Type.Union([Instant, Type.Null()]),
});

const answer = {
  status: 200,
  description: "the window in force, the deadline it starts from and its end",
  body: DeadlineWindow,
  headers: ["cache-control"],
} as const;

export const teacherAssignmentDeadlineWindowPut = defineRoute({
  id: "teacher.assignment-deadline-window.put",
  method: "PUT",
  path: "/api/v1/teacher/assignments/{assignmentId}/deadline-window",
  inventory: "app/api/teacher/assignments/[assignmentId]/deadline-window/route.ts",
  access: "course_teacher",
  summary:
    "The teacher of the assignment gives everyone the same window after the deadline, exactly {windowHours}: 1 to 336 hours, or null for none. A submission made in the window is in time, also where a late one is not allowed. Before the assignment opens the window may change freely; once it is open it is only given or lengthened, and after the deadline of everyone it stays as it is: any other change is 409 conflict. The window in force again changes nothing and keeps its setAt. dueAt is the deadline of everyone. A student, another teacher, an unknown or a malformed assignment returns 404.",
  request: {
    params: closed({ assignmentId: Uuid }),
    contentType: "application/json",
    maxBodyBytes: 1_024,
    body: closed({ windowHours: Hours }),
  },
  responses: [answer],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const teacherAssignmentDeadlineWindowGet = defineRoute({
  id: "teacher.assignment-deadline-window.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/deadline-window",
  inventory: "app/api/teacher/assignments/[assignmentId]/deadline-window/route.ts",
  access: "course_teacher",
  summary:
    "The window after the deadline that the assignment gives everyone, for the teacher of the assignment, with the deadline of everyone and the end of the window. windowHours and closesAt are null without a window. A student, another teacher, an unknown or a malformed assignment id returns 404.",
  request: { params: closed({ assignmentId: Type.String({ minLength: 1 }) }) },
  responses: [answer],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const studentAssignmentDeadlineWindowGet = defineRoute({
  id: "student.assignment-deadline-window.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/deadline-window",
  inventory: "app/api/student/assignments/[assignmentId]/deadline-window/route.ts",
  access: "student_enrolled",
  summary:
    "The window after the deadline that the assignment gives everyone, for a student of the assignment: dueAt is the deadline that holds for the caller, an extension or the one of their team included, and a submission until closesAt is in time. windowHours and closesAt are null without a window. What was submitted after dueAt cannot be withdrawn. An inaccessible, unknown or malformed assignment id returns 404.",
  request: { params: closed({ assignmentId: Type.String({ minLength: 1 }) }) },
  responses: [answer],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const deadlineWindowRoutes = [
  teacherAssignmentDeadlineWindowPut,
  teacherAssignmentDeadlineWindowGet,
  studentAssignmentDeadlineWindowGet,
] as const;
