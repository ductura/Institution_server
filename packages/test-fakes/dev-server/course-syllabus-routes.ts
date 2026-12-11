// KOL-SILABUS-SRV: the syllabus of a course in the dev fake server. A student who is a member of the
// course reads it (a teacher, another student, an unknown and a malformed id read the same 404); the
// holder or a teacher of the course team reads and replaces it (anyone else 403, unknown or malformed
// 404). It lives per fake state and course; a syllabus with nothing in it removes it (null). The same
// syllabus again changes nothing, not even who entered it and when. The texts are bound as in the
// database (institution.is_course_syllabus: length, no control or invisible character, 422). The real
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

// Keyed by the courses array, which a reset of the state (POST /__lazni/ponovno) replaces while the
// State object stays, so a reset also forgets every syllabus.
const stored = new WeakMap<object, Map<string, Stored>>();
const syllabiOf = (state: State): Map<string, Stored> => {
  let found = stored.get(state.courses);
  if (found === undefined) stored.set(state.courses, (found = new Map()));
  return found;
};

// As institution.is_course_rule_text (line breaks allowed) and institution.is_plain_label (a title,
// none): no control, bidirectional or zero-width character, at least one visible character, and at
// most `max` UTF-16 code units, the unit of the contract's maxLength (a JS string length).
const REFUSED_TEXT =
  /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u00AD\u034F\u061C\u180E\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB\u{E0000}-\u{E007F}]/u;
const REFUSED_LABEL =
  /[\u0000-\u001F\u007F-\u009F\u00AD\u034F\u061C\u180E\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB\u{E0000}-\u{E007F}]/u;
const VISIBLE =
  /[^\s\u00A0\u034F\u115F\u1160\u1680\u17B4\u17B5\u180B-\u180D\u2000-\u200A\u202F\u205F\u2800\u3000\u3164\uFE00-\uFE0F\uFFA0\u{E0000}-\u{E0FFF}]/u;
const textWithin = (value: string | null, max: number, label = false): boolean =>
  value === null ||
  (value.length >= 1 &&
    value.length <= max &&
    !(label ? REFUSED_LABEL : REFUSED_TEXT).test(value) &&
    VISIBLE.test(value));

/** As institution.is_course_syllabus for the texts: 500 per outcome, 200 per title, 2000 elsewhere. */
const textsWithinBounds = (input: {
  summary: string | null;
  gradingNote: string | null;
  outcomes: readonly string[];
  units: readonly { title: string; description: string | null }[];
}): boolean =>
  textWithin(input.summary, 2000) &&
  textWithin(input.gradingNote, 2000) &&
  input.outcomes.every((o) => textWithin(o, 500)) &&
  input.units.every((u) => textWithin(u.title, 200, true) && textWithin(u.description, 2000));

const sameContent = (
  stored: Stored,
  next: Omit<Stored, "source" | "enteredByRole" | "enteredAt">,
) =>
  JSON.stringify([stored.summary, stored.outcomes, stored.units, stored.gradingNote]) ===
  JSON.stringify([next.summary, next.outcomes, next.units, next.gradingNote]);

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
    if (!hoursWithinBounds(body.units) || !textsWithinBounds(body))
      return { error: "invalid_input" };
    const found = course(state, params.courseId);
    if (found === undefined) return { error: "not_found" };
    if (!writes(found, account)) return { error: "forbidden" };
    const empty =
      body.outcomes.length === 0 &&
      body.units.length === 0 &&
      body.summary === null &&
      body.gradingNote === null;
    const next = {
      summary: body.summary,
      outcomes: [...body.outcomes],
      // A fixed member order, so that the same syllabus compares equal whatever order it was sent in.
      units: body.units.map((u) => ({
        title: u.title,
        week: u.week,
        hours: u.hours,
        description: u.description,
      })),
      gradingNote: body.gradingNote,
    };
    const old = syllabiOf(state).get(found.id);
    if (empty) syllabiOf(state).delete(found.id);
    else if (old === undefined || !sameContent(old, next)) {
      syllabiOf(state).set(found.id, {
        ...next,
        source: "teacher",
        enteredByRole: found.holderId === account.id ? "holder" : "teacher",
        enteredAt: now.toISOString(),
      });
    }
    return answer(state, found.id) as never;
  },
};
