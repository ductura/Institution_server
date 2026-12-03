// SRV-ED-PROFIL-ALATI: the extra editor tools of an assignment's profile in the dev fake server. The
// teacher of the assignment reads and sets them (none by default, kept in the order formula, code,
// chem; a repeated tool is 422); the student of the assignment reads them. Anyone else reads 404.
import type { Handlers } from "./server.ts";
import { studentAssignments } from "./student-routes.ts";
import { teachesCourse, type State } from "./state.ts";

const ORDER = ["formula", "code", "chem"] as const;
type Tool = (typeof ORDER)[number];
type Setting = { tools: Tool[]; changedAt: string | null };
const SETTINGS = new WeakMap<State, Map<string, Setting>>();

function settingsOf(state: State): Map<string, Setting> {
  let map = SETTINGS.get(state);
  if (map === undefined) {
    map = new Map();
    SETTINGS.set(state, map);
  }
  return map;
}

const settingOf = (state: State, assignmentId: string): Setting =>
  settingsOf(state).get(assignmentId) ?? { tools: [], changedAt: null };

function taught(state: State, account: Parameters<typeof teachesCourse>[1] | null, id: string) {
  const assignment = state.assignments.find((a) => a.id === id.toLowerCase());
  const course = state.courses.find((c) => c.id === assignment?.courseId);
  return assignment !== undefined &&
    course !== undefined &&
    account !== null &&
    teachesCourse(course, account)
    ? assignment
    : null;
}

export const PROFILE_TOOLS_HANDLERS: Handlers = {
  "teacher.assignment-profile-tools.get": ({ state, account, params }) => {
    const assignment = taught(state, account, params.assignmentId);
    if (assignment === null) return { error: "not_found" };
    return { status: 200, body: settingOf(state, assignment.id) };
  },
  "teacher.assignment-profile-tools.put": ({ state, account, params, body, now }) => {
    const assignment = taught(state, account, params.assignmentId);
    if (assignment === null) return { error: "not_found" };
    const wanted: readonly string[] = body.tools;
    if (new Set(wanted).size !== wanted.length) return { error: "invalid_input" };
    const tools = ORDER.filter((tool) => wanted.includes(tool));
    const current = settingOf(state, assignment.id);
    if (current.tools.join(",") === tools.join(",")) return { status: 200, body: current };
    const next = { tools, changedAt: now.toISOString() };
    settingsOf(state).set(assignment.id, next);
    return { status: 200, body: next };
  },
  "student.assignment-profile-tools.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const id = params.assignmentId.toLowerCase();
    if (!studentAssignments(state, account).some((a) => a.id === id)) return { error: "not_found" };
    return { status: 200, body: { tools: settingOf(state, id).tools } };
  },
};
