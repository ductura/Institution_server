// Copying an assignment on the dev fake server (teacher.assignment-copy.post,
// SRV-1904, P-D4): the teacher of the source and of the target course gets a
// new assignment at version 1 with the source's current content and, if sent,
// new dates. Nothing about students is copied: no acknowledgment, read,
// work language exception or work. The rubric of the source's latest version
// is carried as version 1 of the copy's own, and the milestones are carried
// moved by as much as the deadline (FUN-KOPIJA-BAZA): by the deadline's change in
// Europe/Zagreb calendar days, keeping the local time of day, plus the rest as
// elapsed time. The real rules are institution.copy_assignment (20261202190400,
// 20261221220000).
import { randomUUID } from "node:crypto";

import {
  putAssignmentMilestones,
  shiftedAssignmentMilestones,
} from "./assignment-milestones-routes.ts";
import { copyAssignmentRubric } from "./assignment-rubric-routes.ts";
import type { Handlers } from "./server.ts";
import { parseInstant, teachesCourse, type Assignment, type Course, type State } from "./state.ts";

const AI_POLICIES = ["prohibited", "partially_allowed", "encouraged"] as const;

const DAY_MS = 86_400_000;
const ZAGREB = new Intl.DateTimeFormat("en-US", {
  timeZone: "Europe/Zagreb",
  hourCycle: "h23",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
});

/** The local time of Europe/Zagreb at `ms`, read as if it were UTC. */
function zagrebWall(ms: number): number {
  const p: Partial<Record<string, number>> = {};
  for (const { type, value } of ZAGREB.formatToParts(ms)) p[type] = Number(value);
  return (
    Date.UTC(
      p.year ?? 0,
      (p.month ?? 1) - 1,
      p.day ?? 1,
      p.hour ?? 0,
      p.minute ?? 0,
      p.second ?? 0,
    ) +
    (((ms % 1000) + 1000) % 1000)
  );
}

/**
 * `ms` moved by `days` calendar days of Europe/Zagreb, keeping the local time of day, as
 * `(t AT TIME ZONE 'Europe/Zagreb' + days) AT TIME ZONE 'Europe/Zagreb'` does in the database: a
 * local time the new day does not have is read in the offset before the change (an hour later),
 * one it has twice is the later of the two.
 */
export function shiftZagrebDays(ms: number, days: number): number {
  if (days === 0) return ms;
  const wall = zagrebWall(ms) + days * DAY_MS;
  const first = wall - (zagrebWall(wall) - wall);
  return wall - (zagrebWall(first) - first);
}

/** How many Europe/Zagreb calendar days lie between the dates of `from` and `to`. */
function zagrebDaysBetween(from: number, to: number): number {
  return Math.floor(zagrebWall(to) / DAY_MS) - Math.floor(zagrebWall(from) / DAY_MS);
}

/**
 * The key of each copy and what it was made with, keyed by the assignments array, which a reset
 * of the state (POST /__lazni/ponovno) replaces; the State object itself is kept.
 */
const COPIES = new WeakMap<object, Map<string, { id: string; content: string }>>();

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
  let seen = COPIES.get(state.assignments);
  if (seen === undefined) COPIES.set(state.assignments, (seen = new Map()));
  const copies = seen;
  const key = `${accountId}:${requestKey.toLowerCase()}`;
  const earlier = copies.get(key);
  if (earlier !== undefined) {
    return earlier.content === text ? { id: earlier.id, commit: () => {} } : { error: "conflict" };
  }
  // As in the database, the milestones are checked and carried only when the copy is made: a
  // replay answers the earlier copy whatever they are now.
  // The move is the deadline's, as in the database: its change in Zagreb calendar days, plus the
  // rest as elapsed time (none when the deadline moved by whole days).
  const from = Date.parse(source.content.dueAt);
  const days = zagrebDaysBetween(from, Date.parse(dueAt));
  const rest = Date.parse(dueAt) - shiftZagrebDays(from, days);
  const move = (at: number) => shiftZagrebDays(at, days) + rest;
  // The order is kept with the deadline, and with the opening when it moved alike (as the
  // course copy moves it), as institution.copy_assignment checks it.
  const opened = Date.parse(source.content.opensAt);
  const anchors = [{ before: from, after: Date.parse(dueAt) }];
  if (move(opened) === Date.parse(opensAt))
    anchors.push({ before: opened, after: Date.parse(opensAt) });
  const milestones = shiftedAssignmentMilestones(state, source.id, move, opensAt, dueAt, anchors);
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
