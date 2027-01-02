import { randomUUID } from "node:crypto";

import type { Handlers } from "./server.ts";
import { teachesCourse, type Account, type Assignment, type State } from "./state.ts";

// SRV-V17-RUBRIC-DEF: the rubric of an assignment on the dev fake server. A teacher of the
// assignment's course reads it and adds a version (only ever added); a student of the course
// reads it, the six default criteria while none is set. Anyone else, an unknown and a foreign
// assignment read the same 404. The real rules are 20261219240000_assignment_rubric.sql.
type Level = { label: string; descriptor: string };
export type Criterion = { id: string; title: string; levels: Level[] };
type ScaleEntry = { id: string; weight: number | null; points: number[] | null };
type Rubric = { version: number; criteria: Criterion[] };

// Keyed by the assignments array, which a reset of the state replaces (the State object itself is kept).
const rubrics = new WeakMap<object, Map<string, Rubric>>();

// OC-4: the scale of the latest version, by assignment; none stored is a rubric of words.
const scales = new WeakMap<object, Map<string, ScaleEntry[]>>();
const scaleOf = (state: State, assignmentId: string): ScaleEntry[] =>
  scales.get(state.assignments)?.get(assignmentId) ?? [];
function keepScale(state: State, assignmentId: string, scale: ScaleEntry[]): void {
  const all = scales.get(state.assignments) ?? new Map<string, ScaleEntry[]>();
  all.set(assignmentId, scale);
  scales.set(state.assignments, all);
}
function isScale(scale: readonly ScaleEntry[], criteria: readonly Criterion[]): boolean {
  const ids = new Set(criteria.map((criterion) => criterion.id));
  return scale.every(
    ({ id, weight, points }) =>
      ids.delete(id) &&
      (weight !== null || points !== null) &&
      (weight === null || (weight >= 1 && weight <= 100)) &&
      (points === null ||
        points.every((n) => n >= 0 && n <= 1000 && Math.round(n * 10) / 10 === n)),
  );
}

// RUBRIKA-STATISTIKA-SRV: the record of changes, by assignment, newest last. The fake counts no marks
// (the fake work marks are not bound to versions), so the counts of a change are 0.
type Change = {
  id: string;
  fromVersion: number;
  toVersion: number;
  changedAt: string;
  added: string[];
  removed: string[];
  reworded: string[];
};
const changes = new WeakMap<object, Map<string, Change[]>>();

const IDS = ["topic", "structure", "sources", "method", "language", "formatting"];
const defaultCriteria = (): Criterion[] =>
  IDS.map((id) => ({
    id,
    title: `workingCriteria.${id}`,
    levels: ["levelLow", "levelMid", "levelHigh"].map((key) => ({
      label: `assignmentRubric.${key}`,
      descriptor: "",
    })),
  }));

export function assignmentOf(
  state: State,
  account: Account,
  id: string,
  as: "teacher" | "student",
): Assignment | null {
  const assignment = state.assignments.find((a) => a.id === id.toLowerCase());
  const course = state.courses.find((c) => c.id === assignment?.courseId);
  if (assignment === undefined || course === undefined) return null;
  const ok =
    as === "teacher" ? teachesCourse(course, account) : course.studentIds.includes(account.id);
  return ok ? assignment : null;
}

/** The version and criterion ids a work's marks are bound to: the latest stored rubric, else version 0 and the six default criteria. */
export function latestRubricIds(
  state: State,
  assignmentId: string,
): { version: number; ids: string[] } {
  const latest = latestRubricDefinition(state, assignmentId);
  return latest === undefined
    ? { version: 0, ids: [...IDS] }
    : { version: latest.version, ids: latest.criteria.map((criterion) => criterion.id) };
}

export function latestRubricDefinition(state: State, assignmentId: string): Rubric | undefined {
  return rubrics.get(state.assignments)?.get(assignmentId);
}

/** A copy of an assignment: the latest rubric of the source becomes version 1 of the copy's own, none without one (FUN-RUBRIKA-KOPIJA-BAZA). */
export function copyAssignmentRubric(state: State, fromId: string, toId: string): void {
  const all = rubrics.get(state.assignments);
  const latest = all?.get(fromId);
  if (all === undefined || latest === undefined) return;
  all.set(toId, { version: 1, criteria: structuredClone(latest.criteria) });
  keepScale(state, toId, structuredClone(scaleOf(state, fromId)));
}

const blank = (text: string): boolean => text.trim() === "";

export const ASSIGNMENT_RUBRIC_HANDLERS: Handlers = {
  "teacher.assignment-rubric.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = assignmentOf(state, account, params.assignmentId, "teacher");
    if (assignment === null) return { error: "not_found" };
    return {
      status: 200,
      body: rubrics.get(state.assignments)?.get(assignment.id) ?? { version: 0, criteria: [] },
    };
  },
  "teacher.assignment-rubric.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = assignmentOf(state, account, params.assignmentId, "teacher");
    if (assignment === null) return { error: "not_found" };
    const ids = new Set(body.criteria.map((criterion) => criterion.id));
    if (
      ids.size !== body.criteria.length ||
      body.criteria.some(
        (criterion) =>
          blank(criterion.title) || criterion.levels.some((level) => blank(level.label)),
      ) ||
      (body.scale !== undefined && !isScale(body.scale, body.criteria))
    ) {
      return { error: "invalid_input" };
    }
    const all = rubrics.get(state.assignments) ?? new Map<string, Rubric>();
    const latest = all.get(assignment.id)?.version ?? 0;
    if (body.expectedVersion !== latest) return { error: "conflict" };
    const made: Rubric = { version: latest + 1, criteria: body.criteria };
    const before = all.get(assignment.id)?.criteria ?? [];
    const oldScale = scaleOf(state, assignment.id);
    const scale = body.scale ?? oldScale.filter((entry) => ids.has(entry.id));
    const entryOf = (list: ScaleEntry[], id: string) => {
      const entry = list.find((e) => e.id === id);
      return entry === undefined ? "" : JSON.stringify([entry.weight, entry.points]);
    };
    const oldIds = before.length === 0 ? IDS : before.map((criterion) => criterion.id);
    if (latest >= 1) {
      const record = changes.get(state.assignments) ?? new Map<string, Change[]>();
      const list = record.get(assignment.id) ?? [];
      list.push({
        id: randomUUID(),
        fromVersion: latest,
        toVersion: latest + 1,
        changedAt: new Date().toISOString(),
        added: [...ids].filter((id) => !oldIds.includes(id)),
        removed: oldIds.filter((id) => !ids.has(id)),
        reworded: body.criteria
          .filter((criterion) => {
            const old = before.find((b) => b.id === criterion.id);
            return (
              old !== undefined &&
              (JSON.stringify(old) !== JSON.stringify(criterion) ||
                entryOf(oldScale, criterion.id) !== entryOf(scale, criterion.id))
            );
          })
          .map((criterion) => criterion.id),
      });
      record.set(assignment.id, list);
      changes.set(state.assignments, record);
    }
    all.set(assignment.id, made);
    rubrics.set(state.assignments, all);
    keepScale(state, assignment.id, scale);
    return { status: 200, body: made };
  },
  "teacher.assignment-rubric-scale.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = assignmentOf(state, account, params.assignmentId, "teacher");
    if (assignment === null) return { error: "not_found" };
    const version = latestRubricDefinition(state, assignment.id)?.version ?? 0;
    return { status: 200, body: { version, scale: scaleOf(state, assignment.id) } };
  },
  "student.assignment-rubric-scale.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = assignmentOf(state, account, params.assignmentId, "student");
    if (assignment === null) return { error: "not_found" };
    const version = latestRubricDefinition(state, assignment.id)?.version ?? 0;
    return { status: 200, body: { version, scale: scaleOf(state, assignment.id) } };
  },
  "teacher.assignment-rubric-stats.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = assignmentOf(state, account, params.assignmentId, "teacher");
    if (assignment === null) return { error: "not_found" };
    const { version, ids } = latestRubricIds(state, assignment.id);
    return {
      status: 200,
      body: {
        version,
        criteria: ids.map((criterionId) => ({
          criterionId,
          levelLow: 0,
          levelMiddle: 0,
          levelHigh: 0,
          works: 0,
        })),
      },
    };
  },
  "teacher.assignment-rubric-changes.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = assignmentOf(state, account, params.assignmentId, "teacher");
    if (assignment === null) return { error: "not_found" };
    const list = changes.get(state.assignments)?.get(assignment.id) ?? [];
    return {
      status: 200,
      body: {
        changes: [...list].reverse().map((c) => ({ ...c, carriedMarks: 0, droppedMarks: 0 })),
      },
    };
  },
  "student.assignment-rubric-changes.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = assignmentOf(state, account, params.assignmentId, "student");
    if (assignment === null) return { error: "not_found" };
    const list = changes.get(state.assignments)?.get(assignment.id) ?? [];
    return { status: 200, body: { changes: [...list].reverse() } };
  },
  "student.assignment-rubric.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = assignmentOf(state, account, params.assignmentId, "student");
    if (assignment === null) return { error: "not_found" };
    return {
      status: 200,
      body: rubrics.get(state.assignments)?.get(assignment.id) ?? {
        version: 0,
        criteria: defaultCriteria(),
      },
    };
  },
};
