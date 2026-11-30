// FUN-ASISTENT-POVRATNA-SRV: feedback of the assistant on a practice
// assignment, in the dev fake server. As in ASSISTANT_HANDLERS
// (assistant-routes.ts), the dev server has no provider, so a student of the
// assignment reads 503 ai_disabled, the answer of a server without a key;
// anyone else reads 404.
//
// FUN-ASISTENT-POVRATNA-SRV2: the teacher's switch of that feedback, off by
// default, per fake state. A teacher of the assignment's course reads and sets
// it on a practice assignment; another assignment is 422 invalid_input, anyone
// else 404.
import type { Handlers } from "./server.ts";
import { type Account, type State, teachesCourse } from "./state.ts";
import { studentAssignments } from "./student-routes.ts";

const ON = new WeakMap<State, Set<string>>();

function onOf(state: State): Set<string> {
  let set = ON.get(state);
  if (set === undefined) {
    set = new Set();
    ON.set(state, set);
  }
  return set;
}

/** The assignment when the account teaches its course, else null. */
function taughtAssignment(state: State, account: Account, id: string) {
  const assignment = state.assignments.find((a) => a.id === id.toLowerCase());
  const course = state.courses.find((c) => c.id === assignment?.courseId);
  return assignment !== undefined && course !== undefined && teachesCourse(course, account)
    ? assignment
    : null;
}

export const PRACTICE_FEEDBACK_HANDLERS: Handlers = {
  "student.practice-feedback.post": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = studentAssignments(state, account).find(
      (a) => a.id === params.assignmentId.toLowerCase(),
    );
    if (assignment === undefined) return { error: "not_found" };
    return { error: "ai_disabled" };
  },
  "teacher.practice-feedback.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = taughtAssignment(state, account, params.assignmentId);
    if (assignment === null) return { error: "not_found" };
    if (assignment.content.isPractice !== true) return { error: "invalid_input" };
    return { status: 200, body: { enabled: onOf(state).has(assignment.id) } };
  },
  "teacher.practice-feedback.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = taughtAssignment(state, account, params.assignmentId);
    if (assignment === null) return { error: "not_found" };
    if (assignment.content.isPractice !== true) return { error: "invalid_input" };
    if (body.enabled) onOf(state).add(assignment.id);
    else onOf(state).delete(assignment.id);
    return { status: 200, body: { enabled: body.enabled } };
  },
};
