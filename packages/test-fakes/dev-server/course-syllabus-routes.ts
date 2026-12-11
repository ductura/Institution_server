// KOL-SILABUS-SRV: the syllabus of a course in the dev fake server. A student who is a member of the
// course reads it (a teacher, another student, an unknown and a malformed id read the same 404); the
// holder or a teacher of the course team reads and replaces it (anyone else 403, unknown or malformed
// 404). It lives per fake state and course; a syllabus with nothing in it removes it (null). The real
// rules are institution.read_course_syllabus and institution.set_course_syllabus.
import type { Handlers } from "./server.ts";
import type { Account, Course, State } from "./state.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

type Stored = {
  summary: string | null;
  outcomes: string[];
  units: unknown[];
  gradingNote: string | null;
  source: "teacher";
  enteredByRole: "holder" | "teacher";
  enteredAt: string;
};

const stored = new WeakMap<State, Map<string, Stored>>();
const syllabiOf = (state: State): Map<string, Stored> => {
  let found = stored.get(state);
  if (found === undefined) stored.set(state, (found = new Map()));
  return found;
};

const course = (state: State, id: string): Course | undefined =>
  UUID.test(id) ? state.courses.find((c) => c.id === id.toLowerCase()) : undefined;

/** As institution.course_rules_role: a confirmed teacher who holds the course or teaches it itself. */
const writes = (c: Course, account: Account): boolean =>
  account.roles.includes("teacher") &&
  (c.holderId === account.id || (c.teacherIds ?? []).includes(account.id));

/** As hoursWithinBounds in server/http/course-syllabus: 0 to 2000 with at most two decimals, or null. */
const hoursWithinBounds = (units: readonly { hours: number | null }[]): boolean =>
  units.every(
    ({ hours }) =>
      hours === null ||
      (hours >= 0 && hours <= 2000 && Math.abs(hours * 100 - Math.round(hours * 100)) < 1e-6),
  );

const answer = (state: State, courseId: string) => ({
  status: 200,
  body: { courseId, syllabus: syllabiOf(state).get(courseId) ?? null },
});

export const COURSE_SYLLABUS_HANDLERS: Handlers = {
  "student.course-syllabus.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const found = course(state, params.courseId);
    if (found === undefined || !found.studentIds.includes(account.id))
      return { error: "not_found" };
    return answer(state, found.id) as never;
  },
  "teacher.course-syllabus.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const found = course(state, params.courseId);
    if (found === undefined) return { error: "not_found" };
    if (!writes(found, account)) return { error: "forbidden" };
    return answer(state, found.id) as never;
  },
  "teacher.course-syllabus.put": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    // The server checked the body against the contract (422) before this handler; the bound on
    // hours the contract states only in words is checked here, before the course, as in production.
    if (!hoursWithinBounds(body.units)) return { error: "invalid_input" };
    const found = course(state, params.courseId);
    if (found === undefined) return { error: "not_found" };
    if (!writes(found, account)) return { error: "forbidden" };
    const empty =
      body.outcomes.length === 0 &&
      body.units.length === 0 &&
      body.summary === null &&
      body.gradingNote === null;
    if (empty) syllabiOf(state).delete(found.id);
    else {
      syllabiOf(state).set(found.id, {
        summary: body.summary,
        outcomes: [...body.outcomes],
        units: body.units.map((u) => ({ ...u })),
        gradingNote: body.gradingNote,
        source: "teacher",
        enteredByRole: found.holderId === account.id ? "holder" : "teacher",
        enteredAt: now.toISOString(),
      });
    }
    return answer(state, found.id) as never;
  },
};
