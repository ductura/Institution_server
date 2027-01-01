// The switch of a course's analytics on the dev fake server (EF-217): the
// teacher of the course switches one off for every work of the course, the
// student of an assignment reads which are shown. What is off is answered to
// nobody (analyticsShown, asked by the routes of the composition, its shares and
// thresholds and the review flags). Switching on again is 409 once a student
// read or confirmed the notice of an assignment of the course while it was off.
// The fake has no autotyper setting, so that flag is never shown, as the server
// answers without the faculty's file. The real rules are
// app.course_analytics_switch and app.work_analytics_shown (20270101150000).
import { rhythmOn } from "./input-rhythm-routes.ts";
import type { Handlers } from "./server.ts";
import { teachesCourse, type Account, type State, type Work } from "./state.ts";
import { ownAssignment } from "./student-routes.ts";

const KINDS = ["origin_composition", "review_flags", "autotyper_flag"] as const;
type Kind = (typeof KINDS)[number];
type Switch = { enabled: boolean; changedBy: string | null; changedAt: string | null };

const SWITCHES = new WeakMap<State, Map<string, Switch>>();
const DEFAULT: Switch = { enabled: true, changedBy: null, changedAt: null };

const switchOf = (state: State, courseId: string, kind: Kind): Switch =>
  SWITCHES.get(state)?.get(`${courseId}:${kind}`) ?? DEFAULT;

function shownIn(state: State, courseId: string, kind: Kind): boolean {
  if (kind === "autotyper_flag") return false;
  return (
    switchOf(state, courseId, kind).enabled &&
    // The review flags are computed from the composition.
    switchOf(state, courseId, "origin_composition").enabled
  );
}

/** Whether the course of a work shows the analytic; a work without a course shows it. */
export function analyticsShown(
  state: State,
  work: Pick<Work, "assignmentId">,
  kind: "origin_composition" | "review_flags",
): boolean {
  const courseId = state.assignments.find((a) => a.id === work.assignmentId)?.courseId;
  return courseId === undefined || shownIn(state, courseId, kind);
}

const listOf = (state: State, courseId: string) => ({
  analytics: KINDS.map((kind) => ({
    kind,
    ...switchOf(state, courseId, kind),
    shown: shownIn(state, courseId, kind),
  })),
});

function taught(state: State, account: Account, courseId: string) {
  const course = state.courses.find((c) => c.id === courseId);
  return course !== undefined && teachesCourse(course, account) ? course.id : null;
}

function confirmedSince(state: State, courseId: string, since: string): boolean {
  return state.assignments
    .filter((a) => a.courseId === courseId)
    .some(
      (a) =>
        [...a.read.values()].some((at) => at >= since) ||
        [...a.acknowledged.values()].some(({ at }) => at >= since),
    );
}

export const COURSE_ANALYTICS_HANDLERS: Handlers = {
  "teacher.course-analytics.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const courseId = taught(state, account, params.courseId);
    if (courseId === null) return { error: "not_found" };
    return { status: 200, body: listOf(state, courseId) };
  },
  "teacher.course-analytics.put": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const courseId = taught(state, account, params.courseId);
    if (courseId === null) return { error: "not_found" };
    const current = switchOf(state, courseId, body.kind);
    if (current.enabled !== body.enabled) {
      if (body.enabled && confirmedSince(state, courseId, current.changedAt!)) {
        return { error: "conflict" };
      }
      const switches = SWITCHES.get(state) ?? new Map<string, Switch>();
      SWITCHES.set(state, switches);
      switches.set(`${courseId}:${body.kind}`, {
        enabled: body.enabled,
        changedBy: `${account.givenName} ${account.familyName}`,
        changedAt: now.toISOString(),
      });
    }
    return { status: 200, body: listOf(state, courseId) };
  },
  "student.assignment-analytics.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = ownAssignment(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    return {
      status: 200,
      body: {
        analytics: [
          ...KINDS.map((kind) => ({ kind, shown: shownIn(state, assignment.courseId, kind) })),
          { kind: "input_rhythm", shown: rhythmOn(state, assignment.id) },
        ],
      },
    };
  },
};
