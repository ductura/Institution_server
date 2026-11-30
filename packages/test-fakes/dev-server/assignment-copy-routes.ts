// Copying an assignment on the dev fake server (teacher.assignment-copy.post,
// SRV-1904, P-D4): the teacher of the source and of the target course gets a
// new assignment at version 1 with the source's current content and, if sent,
// new dates. Nothing about students is copied: no acknowledgment, read,
// work language exception or work. The rubric of the source's latest version
// is carried as version 1 of the copy's own, and the milestones are carried
// moved by as much as the deadline (FUN-KOPIJA-BAZA; here by elapsed time, not
// by Zagreb calendar days). The real rules are institution.copy_assignment
// (20261202190400, 20261221220000).
import { randomUUID } from "node:crypto";

import {
  putAssignmentMilestones,
  shiftedAssignmentMilestones,
} from "./assignment-milestones-routes.ts";
import { copyAssignmentRubric } from "./assignment-rubric-routes.ts";
import type { Handlers } from "./server.ts";
import { parseInstant, teachesCourse, type Assignment, type Course, type State } from "./state.ts";

const AI_POLICIES = ["prohibited", "partially_allowed", "encouraged"] as const;

/** The key of each copy and what it was made with, per fake state. */
const COPIES = new WeakMap<State, Map<string, { id: string; content: string }>>();

/** One copy checked and not yet written: its id and the write, or the refusal. */
export type AssignmentCopyPlan =
  | { readonly error: "invalid_input" | "conflict" }
  | { readonly id: string; readonly commit: () => void };

/**
 * Checks one copy of `source` into `to` under `requestKey` as institution.copy_assignment
 * does, writing nothing: a replay of the key answers its earlier copy with a write that
 * does nothing. The caller has checked who may copy.
 */
export function planAssignmentCopy(
  state: State,
  accountId: string,
  source: Assignment,
  to: Course,
  requestKey: string,
  opensAt: string,
  dueAt: string,
): AssignmentCopyPlan {
  if (
    opensAt >= dueAt ||
    AI_POLICIES.indexOf(source.content.aiPolicy) > AI_POLICIES.indexOf(to.aiPolicy)
  )
    return { error: "invalid_input" };
  // The groups are the source course's and stay there.
  const content = { ...source.content, opensAt, dueAt };
  delete content.groupIds;
  // The work language is copied too and lives outside the content, so a
  // replay after it changed is a conflict, as in institution.copy_assignment.
  const text = JSON.stringify([to.id, content, source.language]);
  let seen = COPIES.get(state);
  if (seen === undefined) COPIES.set(state, (seen = new Map()));
  const copies = seen;
  const key = `${accountId}:${requestKey.toLowerCase()}`;
  const earlier = copies.get(key);
  if (earlier !== undefined) {
    return earlier.content === text ? { id: earlier.id, commit: () => {} } : { error: "conflict" };
  }
  // As in the database, the milestones are checked and carried only when the copy is made: a
  // replay answers the earlier copy whatever they are now.
  const milestones = shiftedAssignmentMilestones(
    state,
    source.id,
    Date.parse(dueAt) - Date.parse(source.content.dueAt),
    opensAt,
    dueAt,
  );
  if (milestones === null) return { error: "invalid_input" };
  const id = randomUUID();
  return {
    id,
    commit: () => {
      copies.set(key, { id, content: text });
      state.assignments.push({
        id,
        courseId: to.id,
        version: 1,
        content,
        language: source.language,
        acknowledged: new Map(),
        read: new Map(),
        studentLanguage: new Map(),
      });
      copyAssignmentRubric(state, source.id, id);
      putAssignmentMilestones(state, id, milestones);
    },
  };
}

export const ASSIGNMENT_COPY_HANDLERS: Handlers = {
  "teacher.assignment-copy.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const source = state.assignments.find((a) => a.id === params.assignmentId.toLowerCase());
    const from = state.courses.find((c) => c.id === source?.courseId);
    const to = state.courses.find((c) => c.id === body.courseId.toLowerCase());
    if (
      source === undefined ||
      from === undefined ||
      to === undefined ||
      !teachesCourse(from, account) ||
      !teachesCourse(to, account)
    )
      return { error: "not_found" };
    const opensAt =
      body.opensAt === undefined ? source.content.opensAt : parseInstant(body.opensAt);
    const dueAt = body.dueAt === undefined ? source.content.dueAt : parseInstant(body.dueAt);
    if (opensAt === null || dueAt === null) return { error: "invalid_input" };
    const plan = planAssignmentCopy(state, account.id, source, to, body.requestKey, opensAt, dueAt);
    if ("error" in plan) return { error: plan.error };
    plan.commit();
    return { status: 201, body: { id: plan.id, versionNo: 1 } };
  },
};
