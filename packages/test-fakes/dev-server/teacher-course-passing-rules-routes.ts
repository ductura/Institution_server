// KOL-SRV-PRAVILA: how a course is passed ("Kako se polaže") in the dev fake server. The holder or a
// teacher of the course team reads and replaces the rules; a student of the institution is 403 and an
// unknown or malformed course id is 404. The rules live per fake state and course; rules with nothing
// in them remove the rules (null). The real rules are institution.course_rules_editor and
// institution.set_course_passing_rules.
import type { Handlers } from "./server.ts";
import { teachesCourse, type Account, type Course, type State } from "./state.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

type Rules = {
  elements: unknown[];
  passThreshold: { value: number; unit: string } | null;
  signatureCondition: string | null;
  examCondition: string | null;
  partialValidity: string | null;
  gradeScale: unknown[];
  enteredByRole: "holder";
  enteredAt: string;
};

const stored = new WeakMap<State, Map<string, Rules>>();
const rulesOf = (state: State): Map<string, Rules> => {
  let found = stored.get(state);
  if (found === undefined) stored.set(state, (found = new Map()));
  return found;
};

const threshold = (value: number | null, unit: string | null) =>
  value === null || unit === null ? null : { value, unit };

/** The course for the caller, or the refusal: 401 no session, 403 not its team, 404 unknown. */
function editable(
  state: State,
  account: Account | null,
  id: string,
): { course: Course } | { error: "unauthorized" | "forbidden" | "not_found" } {
  if (account === null) return { error: "unauthorized" };
  const course = UUID.test(id) ? state.courses.find((c) => c.id === id.toLowerCase()) : undefined;
  if (course === undefined) return { error: "not_found" };
  return teachesCourse(course, account) ? { course } : { error: "forbidden" };
}

const answer = (state: State, courseId: string) => ({
  status: 200,
  body: { courseId, passingRules: rulesOf(state).get(courseId) ?? null },
});

export const TEACHER_COURSE_PASSING_RULES_HANDLERS: Handlers = {
  "teacher.course-passing-rules.get": ({ state, account, params }) => {
    const found = editable(state, account, params.courseId);
    if ("error" in found) return { error: found.error };
    return answer(state, found.course.id) as never;
  },
  "teacher.course-passing-rules.put": ({ state, account, params, body, now }) => {
    const found = editable(state, account, params.courseId);
    if ("error" in found) return { error: found.error };
    // The server checked the body against the contract (422) before this handler; the bounds the
    // contract states in words and the sums and the scale of the real database are not repeated here.
    const input = body;
    const empty =
      input.elements.length === 0 &&
      input.gradeScale.length === 0 &&
      input.passThreshold === null &&
      input.passThresholdUnit === null &&
      input.signatureCondition === null &&
      input.examCondition === null &&
      input.partialValidity === null;
    const id = found.course.id;
    if (empty) rulesOf(state).delete(id);
    else {
      rulesOf(state).set(id, {
        elements: input.elements.map((e) => ({
          name: e.name,
          points: e.points,
          sharePercent: e.sharePercent,
          threshold: threshold(e.threshold, e.thresholdUnit),
          week: e.week,
          date: e.date,
        })),
        passThreshold: threshold(input.passThreshold, input.passThresholdUnit),
        signatureCondition: input.signatureCondition,
        examCondition: input.examCondition,
        partialValidity: input.partialValidity,
        gradeScale: input.gradeScale,
        enteredByRole: "holder",
        enteredAt: now.toISOString(),
      });
    }
    return answer(state, id) as never;
  },
};
