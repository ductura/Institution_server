// 5-M21-SRV: the rule about a submission after the deadline, in the dev fake
// server: the same boolean as the late-submission routes, with the teacher's
// text and since when it stands. The teacher of the assignment sets it and
// reads it back, a student of its course reads it, anyone else reads 404. Both
// read a late submission with how late it was and the rule at its deadline.
import { forbiddenOf, taught } from "./late-submission-routes.ts";
import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";
import { studentAssignments } from "./student-routes.ts";
import { dueAtOf, historyOf, teacherHistoryOf } from "./submission-withdrawal-routes.ts";

type Text = { allowed: boolean; consequence: string | null; setAt: string };
const RULES = new WeakMap<State, Map<string, Text>>();
/** An assignment nobody has set a rule for. */
const CREATED_AT = "2026-10-01T08:00:00.000Z";

function rulesOf(state: State): Map<string, Text> {
  let rules = RULES.get(state);
  if (rules === undefined) {
    rules = new Map();
    RULES.set(state, rules);
  }
  return rules;
}

/** The rule in force; the boolean may have been changed through the older routes. */
function ruleOf(state: State, id: string) {
  const lateSubmissionAllowed = !forbiddenOf(state).has(id);
  const last = rulesOf(state).get(id) ?? { allowed: true, consequence: null, setAt: CREATED_AT };
  const setAt = last.allowed === lateSubmissionAllowed ? last.setAt : new Date().toISOString();
  rulesOf(state).set(id, { ...last, allowed: lateSubmissionAllowed, setAt });
  return { lateSubmissionAllowed, consequence: last.consequence, setAt };
}

/** The late submissions of a history. The fake keeps only the last rule: null when set after the deadline. */
export function lateOf(state: State, assignmentId: string, studentId: string) {
  const assignment = state.assignments.find((a) => a.id === assignmentId)!;
  const dueAt = dueAtOf(state, assignmentId, studentId, assignment.content.dueAt);
  const last = ruleOf(state, assignmentId);
  return historyOf(state, assignmentId, studentId).flatMap((event) =>
    event.kind === "submission" && event.afterDeadline
      ? [
          {
            submissionId: event.submissionId,
            attempt: event.attempt,
            requestedAt: event.at,
            dueAt,
            lateBySeconds: Math.max(
              1,
              Math.ceil((Date.parse(event.at) - Date.parse(dueAt)) / 1000),
            ),
            rule: last.setAt <= dueAt ? last : null,
          },
        ]
      : [],
  );
}

export const LATE_RULE_HANDLERS: Handlers = {
  "teacher.assignment-late-rule.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const consequence = body.consequence?.normalize("NFC").trim() ?? null;
    if (consequence === "") return { error: "invalid_input" };
    const assignment = taught(state, account, params.assignmentId);
    if (assignment === null) return { error: "not_found" };
    const before = ruleOf(state, assignment.id);
    if (
      before.lateSubmissionAllowed !== body.lateSubmissionAllowed ||
      before.consequence !== consequence
    ) {
      if (body.lateSubmissionAllowed) forbiddenOf(state).delete(assignment.id);
      else forbiddenOf(state).add(assignment.id);
      rulesOf(state).set(assignment.id, {
        allowed: body.lateSubmissionAllowed,
        consequence,
        setAt: new Date().toISOString(),
      });
    }
    return { status: 200, body: ruleOf(state, assignment.id) };
  },
  "teacher.assignment-late-rule.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = taught(state, account, params.assignmentId);
    if (assignment === null) return { error: "not_found" };
    return { status: 200, body: ruleOf(state, assignment.id) };
  },
  "student.assignment-late-rule.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = studentAssignments(state, account).find(
      (a) => a.id === params.assignmentId.toLowerCase(),
    );
    if (assignment === undefined) return { error: "not_found" };
    return { status: 200, body: ruleOf(state, assignment.id) };
  },
  "student.late-submissions.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = studentAssignments(state, account).find(
      (a) => a.id === params.assignmentId.toLowerCase(),
    );
    if (assignment === undefined) return { error: "not_found" };
    return { status: 200, body: { submissions: lateOf(state, assignment.id, account.id) } };
  },
  // The dev server has no assignment that hides the names.
  "teacher.late-submissions.get": (call) => {
    if (call.account === null) return { error: "unauthorized" };
    if (teacherHistoryOf(call) === null) return { error: "not_found" };
    const { assignmentId, studentId } = call.params;
    const submissions = lateOf(call.state, assignmentId.toLowerCase(), studentId.toLowerCase());
    return { status: 200, body: { withheld: false, submissions } };
  },
};
