// ANON-OCJENJIVANJE-SRV: anonymous grading of an assignment on the dev fake server
// (teacher.anonymous-grading.get, .put and .reveal.post). Off by default; the course teacher
// (the holder or a teacher of the whole course) turns it on or off and reveals, a teacher of one
// of its groups reads. The fake keeps no submissions or grades for this, so a change is always
// allowed before a reveal and ungradedCount is 0; of the other fake reads only
// teacher.course-work-grades.get leaves a hidden assignment out (hidesNames). The real rules are
// 20261226150000_anonymous_grading.sql.
import type { Handlers } from "./server.ts";
import type { Account, Course, State } from "./state.ts";

type Entry = {
  state: "off" | "hidden" | "revealed";
  changedAt: string | null;
  changedByName: string | null;
};
const ENTRIES = new WeakMap<State, Map<string, Entry>>();

function entriesOf(state: State): Map<string, Entry> {
  let map = ENTRIES.get(state);
  if (map === undefined) {
    map = new Map();
    ENTRIES.set(state, map);
  }
  return map;
}

/** "course" for the course teacher, "group" for a group teacher, null otherwise or unknown. */
function relationOf(state: State, account: Account, assignmentId: string) {
  const assignment = state.assignments.find((a) => a.id === assignmentId.toLowerCase());
  const course: Course | undefined = state.courses.find((c) => c.id === assignment?.courseId);
  if (assignment === undefined || course === undefined) return null;
  if (course.holderId === account.id || (course.teacherIds ?? []).includes(account.id)) {
    return { relation: "course" as const, id: assignment.id };
  }
  if (course.groups.some((g) => g.teacherIds.includes(account.id))) {
    return { relation: "group" as const, id: assignment.id };
  }
  return null;
}

const OFF: Entry = { state: "off", changedAt: null, changedByName: null };

/** Whether the names of an assignment are hidden now, for the reads that leave it out. */
export function hidesNames(state: State, assignmentId: string): boolean {
  return entriesOf(state).get(assignmentId)?.state === "hidden";
}

export const ANONYMOUS_GRADING_HANDLERS: Handlers = {
  "teacher.anonymous-grading.get": ({ state, account, params, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    const found = relationOf(state, account, params.assignmentId);
    if (found === null) return { error: "not_found" };
    const entry = entriesOf(state).get(found.id) ?? OFF;
    return { status: 200, body: { ...entry, ungradedCount: 0 } };
  },
  "teacher.anonymous-grading.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const found = relationOf(state, account, params.assignmentId);
    if (found?.relation !== "course") return { error: "not_found" };
    const current = entriesOf(state).get(found.id) ?? OFF;
    if (current.state === "revealed") return { error: "conflict" };
    const enabled = body.enabled === true;
    if ((current.state === "hidden") === enabled) return { status: 200, body: { changed: false } };
    entriesOf(state).set(found.id, {
      state: enabled ? "hidden" : "off",
      changedAt: new Date().toISOString(),
      changedByName: `${account.givenName} ${account.familyName}`,
    });
    return { status: 200, body: { changed: true } };
  },
  "teacher.anonymous-grading.reveal.post": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const found = relationOf(state, account, params.assignmentId);
    if (found?.relation !== "course") return { error: "not_found" };
    const current = entriesOf(state).get(found.id) ?? OFF;
    if (current.state === "revealed") return { status: 200, body: { changed: false } };
    if (current.state !== "hidden") return { error: "conflict" };
    entriesOf(state).set(found.id, {
      state: "revealed",
      changedAt: new Date().toISOString(),
      changedByName: `${account.givenName} ${account.familyName}`,
    });
    return { status: 200, body: { changed: true } };
  },
};
