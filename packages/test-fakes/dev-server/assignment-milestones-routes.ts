import { randomUUID } from "node:crypto";

import type { Handlers } from "./server.ts";
import { teachesCourse, type Account, type State, type Work, type WorkMilestone } from "./state.ts";

// FUN-PLANER-SRV: the milestones (interim deadlines) of a course assignment on the dev fake
// server. The teacher of the course reads and replaces the whole list; anyone else, a mentorship
// assignment, an unknown and a foreign assignment read the same 404. The list is shared with
// milestone-routes.ts: work.milestones.get and work.milestone-states.get of a work in the
// assignment answer these milestones after the work's own, a teacher of the work moves the
// deadline of one for that work only, the student owner submits one and the teacher of the
// course asks for a revision or approves it (FUN-ETAPE-PREDAJA-FAKE, in milestone-routes.ts). The
// real rules are 20261221140000_assignment_milestones.sql and 20261221200000_course_milestone_review.sql.

type Stored = { id: string; title: string; description: string; dueAt: string };

// Keyed by the assignments array, which a reset of the state replaces (the State object itself is kept).
const lists = new WeakMap<object, Map<string, Stored[]>>();
/** The deadline of one course milestone moved for one work: key documentId + "/" + milestoneId. */
const moved = new WeakMap<object, Map<string, string>>();

const listsOf = (state: State): Map<string, Stored[]> => {
  const all = lists.get(state.assignments) ?? new Map<string, Stored[]>();
  lists.set(state.assignments, all);
  return all;
};
const movedOf = (state: State): Map<string, string> => {
  const all = moved.get(state.assignments) ?? new Map<string, string>();
  moved.set(state.assignments, all);
  return all;
};

/** The course milestones of a work, in their order, with this work's own deadlines. */
export function courseMilestonesOfWork(state: State, work: Work): WorkMilestone[] {
  const own = movedOf(state);
  return (lists.get(state.assignments)?.get(work.assignmentId) ?? []).map((m) => ({
    id: m.id,
    title: m.title,
    description: m.description,
    dueAt: own.get(`${work.documentId}/${m.id}`) ?? m.dueAt,
    state: "open" as const,
  }));
}

/** Moves the deadline of one course milestone for one work; null when the work has no such milestone. */
export function moveCourseMilestoneDue(
  state: State,
  work: Work,
  milestoneId: string,
  dueAt: string,
): WorkMilestone | null {
  const known = lists.get(state.assignments)?.get(work.assignmentId) ?? [];
  if (!known.some((m) => m.id === milestoneId)) return null;
  movedOf(state).set(`${work.documentId}/${milestoneId}`, dueAt);
  return courseMilestonesOfWork(state, work).find((m) => m.id === milestoneId) ?? null;
}

/** The course assignment the account teaches the course of, or null (C-23: one answer for all else). */
export function taughtAssignment(state: State, account: Account, id: string) {
  const assignment = state.assignments.find((a) => a.id === id.toLowerCase());
  const course = state.courses.find((c) => c.id === assignment?.courseId);
  if (assignment === undefined || course === undefined || !teachesCourse(course, account)) {
    return null;
  }
  if (state.mentorships.some((m) => m.assignmentId === assignment.id)) return null;
  return assignment;
}

const answer = (list: readonly Stored[]) => ({
  milestones: list.map(({ id, title, description, dueAt }) => ({ id, title, description, dueAt })),
});

export const ASSIGNMENT_MILESTONES_HANDLERS: Handlers = {
  "teacher.assignment-milestones.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = taughtAssignment(state, account, params.assignmentId);
    if (assignment === null) return { error: "not_found" };
    return { status: 200, body: answer(listsOf(state).get(assignment.id) ?? []) };
  },
  "teacher.assignment-milestones.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = taughtAssignment(state, account, params.assignmentId);
    if (assignment === null) return { error: "not_found" };
    const before = listsOf(state).get(assignment.id) ?? [];
    const opens = Date.parse(assignment.content.opensAt);
    const closes = Date.parse(assignment.content.dueAt);
    const kept = new Set<string>();
    const next: Stored[] = [];
    let previous = -Infinity;
    for (const item of body.milestones) {
      const at = Date.parse(item.dueAt);
      const id = item.id?.toLowerCase();
      if (
        item.title.trim() === "" ||
        !Number.isFinite(at) ||
        at < opens ||
        at > closes ||
        at < previous ||
        (id !== undefined && (kept.has(id) || !before.some((m) => m.id === id)))
      ) {
        return { error: "invalid_input" };
      }
      previous = at;
      if (id !== undefined) kept.add(id);
      next.push({
        id: id ?? randomUUID(),
        title: item.title,
        description: item.description ?? "",
        dueAt: new Date(at).toISOString(),
      });
    }
    const removed = before.filter((m) => !kept.has(m.id)).map((m) => m.id);
    const progress = [...state.milestoneProgress.keys()];
    if (removed.some((id) => progress.some((key) => key.endsWith(`/${id}`)))) {
      return { error: "conflict" };
    }
    const own = movedOf(state);
    for (const key of [...own.keys()]) {
      if (removed.some((id) => key.endsWith(`/${id}`))) own.delete(key);
    }
    listsOf(state).set(assignment.id, next);
    return { status: 200, body: answer(next) };
  },
};

/** One date before and after a copy's move, in epoch milliseconds. */
export type MovedInstant = { readonly before: number; readonly after: number };

/**
 * FUN-KOPIJA-SRV: the milestones of a source assignment as a copy carries them, each deadline moved
 * by `move` (epoch milliseconds in and out), fresh ids and nothing about a work; null when
 * institution.copy_assignment refuses the copy with ZD422: (a) one would leave the copy's
 * [opensAt, dueAt], or (b) the move would not keep the order of the milestones and `anchors` (the
 * deadline, and the opening when it moved alike): across a change of summer time 02:45 and 03:15
 * can become 03:45 and 03:15 (Codex on SRV#1148). Every pair keeps its order: an earlier one stays
 * strictly earlier.
 */
export function shiftedAssignmentMilestones(
  state: State,
  fromId: string,
  move: (dueAtMs: number) => number,
  opensAt: string,
  dueAt: string,
  anchors: readonly MovedInstant[] = [],
): readonly Stored[] | null {
  const opens = Date.parse(opensAt);
  const closes = Date.parse(dueAt);
  const out: Stored[] = [];
  const all: MovedInstant[] = [...anchors];
  for (const m of lists.get(state.assignments)?.get(fromId) ?? []) {
    const before = Date.parse(m.dueAt);
    const at = move(before);
    if (!Number.isFinite(at) || at < opens || at > closes) return null;
    all.push({ before, after: at });
    out.push({ ...m, id: randomUUID(), dueAt: new Date(at).toISOString() });
  }
  for (const x of all) {
    if (all.some((y) => x.before < y.before && !(x.after < y.after))) return null;
  }
  return out;
}

/** FUN-KOPIJA-SRV: the milestones of a new copy (from shiftedAssignmentMilestones). */
export function putAssignmentMilestones(
  state: State,
  assignmentId: string,
  milestones: readonly Stored[],
): void {
  if (milestones.length > 0) listsOf(state).set(assignmentId, [...milestones]);
}
