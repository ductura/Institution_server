// ED-NOV-16-SRV: which types of sources an assignment allows, in the dev fake
// server: the teacher of the assignment sets them with a note and reads them
// back, a student of its course reads them, anyone else reads 404. Nothing
// here refuses a submission.
import { ASSIGNMENT_SOURCE_TYPES } from "../../../server/contracts/index.ts";
import { taught } from "./late-submission-routes.ts";
import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";
import { studentAssignments } from "./student-routes.ts";

type Rule = { allowedTypes: string[]; note: string | null; setAt: string | null };
const RULES = new WeakMap<State, Map<string, Rule>>();

function rulesOf(state: State): Map<string, Rule> {
  let rules = RULES.get(state);
  if (rules === undefined) {
    rules = new Map();
    RULES.set(state, rules);
  }
  return rules;
}
const ruleOf = (state: State, id: string): Rule =>
  rulesOf(state).get(id) ?? { allowedTypes: [], note: null, setAt: null };

export const SOURCE_RULE_HANDLERS: Handlers = {
  "teacher.assignment-source-rule.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const note = body.note?.normalize("NFC").trim() ?? null;
    const allowedTypes = ASSIGNMENT_SOURCE_TYPES.filter((t) => body.allowedTypes.includes(t));
    if (note === "" || allowedTypes.length !== body.allowedTypes.length) {
      return { error: "invalid_input" };
    }
    const assignment = taught(state, account, params.assignmentId);
    if (assignment === null) return { error: "not_found" };
    const before = ruleOf(state, assignment.id);
    if (before.note !== note || before.allowedTypes.join() !== allowedTypes.join()) {
      rulesOf(state).set(assignment.id, { allowedTypes, note, setAt: new Date().toISOString() });
    }
    return { status: 200, body: ruleOf(state, assignment.id) };
  },
  "teacher.assignment-source-rule.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = taught(state, account, params.assignmentId);
    if (assignment === null) return { error: "not_found" };
    return { status: 200, body: ruleOf(state, assignment.id) };
  },
  "student.assignment-source-rule.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = studentAssignments(state, account).find(
      (a) => a.id === params.assignmentId.toLowerCase(),
    );
    if (assignment === undefined) return { error: "not_found" };
    return { status: 200, body: ruleOf(state, assignment.id) };
  },
};
