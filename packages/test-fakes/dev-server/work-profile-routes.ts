// RAD-PROFIL: the data and profile of a student's work (title, author, kind,
// pattern, export settings) and the rules choice of student.work-rules. Only
// the student of the work changes it; a reader of the work reads it without
// the rules (C-23).
import { lektaProfileOf } from "../../../server/domain/index.ts";
import type { Handlers } from "./server.ts";
import { readerOf, type State } from "./state.ts";
import { ownAssignment } from "./student-routes.ts";

const EMPTY = {
  title: null,
  author: null,
  kind: null,
  pattern: "auto" as const,
  exportSettings: null,
};

const keyOf = (assignmentId: string, studentId: string) => `${assignmentId}:${studentId}`;
const profileOf = (state: State, key: string) => state.workProfiles.get(key) ?? EMPTY;
const rulesOf = (state: State, key: string) =>
  state.workRules.get(key) ?? { mode: "unit" as const, profileId: null };

export const WORK_PROFILE_HANDLERS: Handlers = {
  "student.work-profile.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const key = keyOf(assignment.id, account.id);
    return { status: 200, body: { ...profileOf(state, key), rules: rulesOf(state, key) } };
  },
  "student.work-profile.patch": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    if (
      body.pattern !== undefined &&
      body.pattern !== "auto" &&
      lektaProfileOf(body.pattern) === null
    )
      return { error: "invalid_input" };
    const key = keyOf(assignment.id, account.id);
    const before = rulesOf(state, key);
    let rules = before;
    if (body.rules !== undefined) {
      const profileId = body.rules.profileId ?? null;
      if (
        body.rules.mode === "other"
          ? profileId === null || lektaProfileOf(profileId) === null
          : profileId !== null
      )
        return { error: "invalid_input" };
      rules = { mode: body.rules.mode, profileId };
    }
    const old = profileOf(state, key);
    const rulesChanged = rules.mode !== before.mode || rules.profileId !== before.profileId;
    const profile = {
      title: body.title === undefined ? old.title : body.title,
      author: body.author === undefined ? old.author : body.author,
      kind: body.kind === undefined ? old.kind : body.kind,
      pattern: body.pattern ?? old.pattern,
      exportSettings:
        body.exportSettings !== undefined
          ? body.exportSettings
          : rulesChanged
            ? null
            : old.exportSettings,
    };
    state.workProfiles.set(key, profile);
    if (body.rules !== undefined) state.workRules.set(key, rules);
    return { status: 200, body: { ...profile, rules } };
  },
  "teacher.work-profile.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignmentId = params.assignmentId.toLowerCase();
    const studentId = params.studentId.toLowerCase();
    const work = state.works.find(
      (w) => w.assignmentId === assignmentId && w.studentId === studentId,
    );
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    return {
      status: 200,
      body: { ...profileOf(state, keyOf(assignmentId, studentId)), rules: null },
    };
  },
};
