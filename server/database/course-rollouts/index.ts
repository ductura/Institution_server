// SRV-PIL-UVODJENJE-PO-KOLEGIJIMA: the database port of the per-course move to
// submission through Ductura (20261226100000_course_ductura_rollout.sql). A
// confirmed administrator of the institution lists every course with its state,
// sets or clears the date of one; a member of a course reads its state. The
// institution, the author and the day (in Zagreb) come from the session and the
// database clock. The checks here are the database's own, so an input they
// refuse never reaches it. Nothing is forced: no date set is state "none".
import type { WithActor } from "../index.ts";
import { isExamTermDay } from "../faculty-exam-terms/index.ts";

export const COURSE_ROLLOUT_STATES = ["none", "planned", "active", "finished"] as const;
export type CourseRolloutState = (typeof COURSE_ROLLOUT_STATES)[number];

/** The most courses one list holds (the function's limit). */
export const COURSE_ROLLOUTS_MAX = 1000;

export type CourseRolloutInput = {
  /** The day from which submission goes through Ductura, YYYY-MM-DD. */
  readonly startsOn: string;
  /** The last day, YYYY-MM-DD, or null while open. */
  readonly endsOn: string | null;
  /** A standing exam term of the institution the date is for, or null. */
  readonly examTermId: string | null;
};

export type CourseRollout = {
  readonly courseId: string;
  readonly courseName: string;
  readonly academicYear: string;
  readonly startsOn: string | null;
  readonly endsOn: string | null;
  readonly examTermId: string | null;
  readonly state: CourseRolloutState;
};

export type MemberCourseRollout = {
  readonly startsOn: string;
  readonly endsOn: string | null;
  readonly state: Exclude<CourseRolloutState, "none">;
};

export type CourseRolloutRefusal =
  "unauthenticated" | "forbidden" | "not_found" | "invalid" | "unavailable";

export type CourseRolloutResult<T> =
  { readonly status: "ok"; readonly value: T } | { readonly status: CourseRolloutRefusal };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const YEAR = /^[0-9]{4}\/[0-9]{4}$/u;

const LIST_SQL = `SELECT course_id::text AS course_id, course_name, academic_year,
       to_char(starts_on, 'YYYY-MM-DD') AS starts_on, to_char(ends_on, 'YYYY-MM-DD') AS ends_on,
       exam_term_id::text AS exam_term_id, state
  FROM institution.course_rollouts()`;
const SET_SQL = "SELECT institution.set_course_rollout($1::uuid, $2::date, $3::date, $4::uuid)";
const CLEAR_SQL = "SELECT institution.clear_course_rollout($1::uuid)";
const MEMBER_SQL = `SELECT to_char(starts_on, 'YYYY-MM-DD') AS starts_on, to_char(ends_on, 'YYYY-MM-DD') AS ends_on, state
  FROM institution.member_course_rollout($1::uuid)`;

const REFUSALS: ReadonlyMap<string, CourseRolloutRefusal> = new Map([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
  ["ZD422", "invalid"],
]);

function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

/** A known refusal of the database as its outcome; anything else is thrown on. */
async function outcomeOf<T>(work: () => Promise<T>): Promise<CourseRolloutResult<T>> {
  try {
    return { status: "ok", value: await work() };
  } catch (error) {
    const code = codeOf(error);
    const refusal = typeof code === "string" ? REFUSALS.get(code) : undefined;
    if (refusal !== undefined) return { status: refusal };
    throw error;
  }
}

function cell(row: unknown, key: string): unknown {
  return typeof row === "object" && row !== null && Object.hasOwn(row, key)
    ? (row as Record<string, unknown>)[key]
    : undefined;
}

function isState(value: unknown): value is CourseRolloutState {
  return (COURSE_ROLLOUT_STATES as readonly unknown[]).includes(value);
}

/** One listed row in the shape of the contract, or a throw. */
export function courseRolloutOf(row: unknown): CourseRollout {
  const courseId = cell(row, "course_id");
  const courseName = cell(row, "course_name");
  const academicYear = cell(row, "academic_year");
  const startsOn = cell(row, "starts_on");
  const endsOn = cell(row, "ends_on");
  const examTermId = cell(row, "exam_term_id");
  const state = cell(row, "state");
  if (
    typeof courseId !== "string" ||
    !UUID.test(courseId) ||
    typeof courseName !== "string" ||
    courseName.length === 0 ||
    typeof academicYear !== "string" ||
    !YEAR.test(academicYear) ||
    !(startsOn === null || isExamTermDay(startsOn)) ||
    !(endsOn === null || isExamTermDay(endsOn)) ||
    !(examTermId === null || (typeof examTermId === "string" && UUID.test(examTermId))) ||
    !isState(state) ||
    (state === "none") !== (startsOn === null)
  ) {
    throw new Error("course rollout row outside its shape");
  }
  return { courseId, courseName, academicYear, startsOn, endsOn, examTermId, state };
}

/** True when the input is as the database accepts it (day order included). */
export function isCourseRolloutInput(input: CourseRolloutInput): boolean {
  return (
    isExamTermDay(input.startsOn) &&
    (input.endsOn === null || (isExamTermDay(input.endsOn) && input.endsOn >= input.startsOn)) &&
    (input.examTermId === null || UUID.test(input.examTermId))
  );
}

export function createCourseRollouts(withActor: WithActor) {
  return {
    /** Every course of the own institution with its date and state. */
    list: (token: string): Promise<CourseRolloutResult<CourseRollout[]>> =>
      outcomeOf(() =>
        withActor(token, async (tx) =>
          (await tx.query<Record<string, unknown>>(LIST_SQL, [])).rows.map(courseRolloutOf),
        ),
      ),

    /** Sets the date of a course; the same date again writes nothing. A malformed id is not_found. */
    assign: async (
      token: string,
      courseId: string,
      input: CourseRolloutInput,
    ): Promise<CourseRolloutResult<null>> => {
      if (!UUID.test(courseId)) return { status: "not_found" };
      if (!isCourseRolloutInput(input)) return { status: "invalid" };
      return outcomeOf(() =>
        withActor(token, async (tx) => {
          await tx.query(SET_SQL, [courseId, input.startsOn, input.endsOn, input.examTermId]);
          return null;
        }),
      );
    },

    /** Clears the date of a course (it works as before); a malformed id is not_found. */
    clear: async (token: string, courseId: string): Promise<CourseRolloutResult<null>> => {
      if (!UUID.test(courseId)) return { status: "not_found" };
      return outcomeOf(() =>
        withActor(token, async (tx) => {
          await tx.query(CLEAR_SQL, [courseId]);
          return null;
        }),
      );
    },

    /** A member's read of a course's state; null when there is no date or the caller is no member. */
    memberState: async (
      token: string,
      courseId: string,
    ): Promise<CourseRolloutResult<MemberCourseRollout | null>> => {
      if (!UUID.test(courseId)) return { status: "ok", value: null };
      return outcomeOf(() =>
        withActor(token, async (tx) => {
          const rows = (await tx.query<Record<string, unknown>>(MEMBER_SQL, [courseId])).rows;
          if (rows.length === 0) return null;
          const row = rows[0];
          const startsOn = cell(row, "starts_on");
          const endsOn = cell(row, "ends_on");
          const state = cell(row, "state");
          if (
            rows.length !== 1 ||
            !isExamTermDay(startsOn) ||
            !(endsOn === null || isExamTermDay(endsOn)) ||
            !isState(state) ||
            state === "none"
          ) {
            throw new Error("course rollout state outside its shape");
          }
          return { startsOn, endsOn, state };
        }),
      );
    },
  };
}

export type CourseRollouts = ReturnType<typeof createCourseRollouts>;
