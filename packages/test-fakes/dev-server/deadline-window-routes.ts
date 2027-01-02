// OC-308: the window after the deadline that an assignment gives everyone, in
// the dev fake server. The teacher of the assignment sets it and reads it back,
// a student of its course reads it with their own deadline, anyone else reads
// 404. Once the assignment is open it is only given or lengthened, after the
// deadline of everyone no longer changed. A submission pins its end.
import { taught } from "./late-submission-routes.ts";
import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";
import { studentAssignments } from "./student-routes.ts";
import { dueAtOf } from "./submission-withdrawal-routes.ts";

type Window = { hours: number | null; setAt: string | null };
const WINDOWS = new WeakMap<State, Map<string, Window>>();
const HOUR_MS = 3_600_000;
/** No student: only an extension given to everyone counts. */
const EVERYONE = "";

function windowsOf(state: State): Map<string, Window> {
  let windows = WINDOWS.get(state);
  if (windows === undefined) {
    windows = new Map();
    WINDOWS.set(state, windows);
  }
  return windows;
}

/** The end of the window after a deadline; the deadline itself without one. */
export function windowEndOf(state: State, assignmentId: string, dueAt: string): string {
  const hours = windowsOf(state).get(assignmentId)?.hours ?? 0;
  return new Date(Date.parse(dueAt) + hours * HOUR_MS).toISOString();
}

function viewOf(state: State, assignment: State["assignments"][number], studentId: string) {
  const { hours, setAt } = windowsOf(state).get(assignment.id) ?? { hours: null, setAt: null };
  const dueAt = dueAtOf(state, assignment.id, studentId, assignment.content.dueAt);
  const closesAt = hours === null ? null : windowEndOf(state, assignment.id, dueAt);
  return { windowHours: hours, dueAt, closesAt, setAt };
}

export const DEADLINE_WINDOW_HANDLERS: Handlers = {
  "teacher.assignment-deadline-window.put": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = taught(state, account, params.assignmentId);
    if (assignment === null) return { error: "not_found" };
    const before = viewOf(state, assignment, EVERYONE);
    const hours = body.windowHours;
    if (before.windowHours !== hours) {
      const open = Date.parse(assignment.content.opensAt) <= now.getTime();
      const shorter = hours === null || hours < (before.windowHours ?? 0);
      if (now.getTime() > Date.parse(before.dueAt) || (open && shorter)) {
        return { error: "conflict" };
      }
      windowsOf(state).set(assignment.id, { hours, setAt: now.toISOString() });
    }
    return { status: 200, body: viewOf(state, assignment, EVERYONE) };
  },
  "teacher.assignment-deadline-window.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = taught(state, account, params.assignmentId);
    if (assignment === null) return { error: "not_found" };
    return { status: 200, body: viewOf(state, assignment, EVERYONE) };
  },
  "student.assignment-deadline-window.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = studentAssignments(state, account).find(
      (a) => a.id === params.assignmentId.toLowerCase(),
    );
    if (assignment === undefined) return { error: "not_found" };
    return { status: 200, body: viewOf(state, assignment, account.id) };
  },
};
