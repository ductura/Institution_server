// OC-9 and OC-45: the two settings of an assignment about points and the account of
// one work, in the dev fake server, with the server's own arithmetic. The fake keeps
// only the last late rule: none is given for a deadline before it was set.
import {
  latePercent,
  pointsAfter,
  sumPoints,
  type LateDeduction,
} from "../../../server/domain/index.ts";

import { hidesNames } from "./anonymous-grading-routes.ts";
import { scaleOf } from "./assignment-rubric-routes.ts";
import { lateOf } from "./late-rule-routes.ts";
import { taught } from "./late-submission-routes.ts";
import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";
import { studentAssignments } from "./student-routes.ts";
import { taughtWork } from "./teacher-routes.ts";
import { marksOf } from "./work-rubric-routes.ts";

type Rule = {
  sumPoints: boolean;
  lateDeduction: LateDeduction | null;
  lateDeductionSetAt: string | null;
};
const OFF: Rule = { sumPoints: false, lateDeduction: null, lateDeductionSetAt: null };
// Keyed by the assignments array, which a reset of the state replaces.
const RULES = new WeakMap<object, Map<string, Rule>>();
const ruleOf = (state: State, id: string): Rule => RULES.get(state.assignments)?.get(id) ?? OFF;

export const POINTS_RULE_HANDLERS: Handlers = {
  "teacher.assignment-points-rule.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = taught(state, account, params.assignmentId);
    if (assignment === null) return { error: "not_found" };
    if (assignment.content.isPractice === true && (body.sumPoints || body.lateDeduction !== null)) {
      return { error: "invalid_input" };
    }
    const before = ruleOf(state, assignment.id);
    const same = JSON.stringify(before.lateDeduction) === JSON.stringify(body.lateDeduction);
    const rule: Rule = {
      sumPoints: body.sumPoints,
      lateDeduction: body.lateDeduction,
      lateDeductionSetAt: same ? before.lateDeductionSetAt : new Date().toISOString(),
    };
    const rules = RULES.get(state.assignments) ?? new Map<string, Rule>();
    rules.set(assignment.id, rule);
    RULES.set(state.assignments, rules);
    return { status: 200, body: rule };
  },
  "teacher.assignment-points-rule.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = taught(state, account, params.assignmentId);
    if (assignment === null) return { error: "not_found" };
    return { status: 200, body: ruleOf(state, assignment.id) };
  },
  "student.assignment-points-rule.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = studentAssignments(state, account).find(
      (a) => a.id === params.assignmentId.toLowerCase(),
    );
    if (assignment === undefined) return { error: "not_found" };
    const { lateDeduction, lateDeductionSetAt } = ruleOf(state, assignment.id);
    return { status: 200, body: { lateDeduction, lateDeductionSetAt } };
  },
  "teacher.work-points.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find(({ documentId }) => documentId === params.documentId);
    if (work === undefined || !taughtWork(state, account, work.documentId)) {
      return { error: "not_found" };
    }
    const { assignmentId, studentId } = work;
    const rule = ruleOf(state, assignmentId);
    const scale = scaleOf(state, assignmentId);
    const { rubricVersion, marks } = marksOf(state, account.id, work.documentId, assignmentId);
    const total = rule.sumPoints
      ? sumPoints(
          marks.map(({ criterionId: id, level }) => ({
            id,
            level,
            points: scale.find((entry) => entry.id === id)?.points ?? null,
          })),
        )
      : null;
    const sum =
      total === null
        ? null
        : { rubricVersion, ...total, missing: [...total.missing], unscored: [...total.unscored] };
    if (hidesNames(state, assignmentId)) {
      return { status: 200, body: { sum, late: { withheld: true } } };
    }
    const points = sum !== null && sum.missing.length === 0 ? sum.points : null;
    const { lateDeduction: deduction, lateDeductionSetAt: setAt } = rule;
    const submissions = lateOf(state, assignmentId, studentId).map(({ rule: _rule, ...late }) => {
      if (deduction === null || setAt === null || setAt > late.dueAt) {
        return { ...late, rule: null, proposal: null };
      }
      const percent = latePercent(deduction, late.lateBySeconds);
      return {
        ...late,
        rule: { deduction, setAt },
        proposal: {
          percent,
          points,
          pointsAfter: points === null ? null : pointsAfter(points, percent),
        },
      };
    });
    return { status: 200, body: { sum, late: { withheld: false, submissions } } };
  },
};
