// The per-course Ductura rollout on the dev fake server
// (institution.course-rollouts.get, institution.course-rollout.put and .delete,
// SRV-PIL-UVODJENJE-PO-KOLEGIJIMA). Only the administrator reads or changes the
// dates; a course with no date is state none and works as before. The state is
// computed on the day in Zagreb, as the database does.
import { isStandingFacultyExamTerm } from "./faculty-exam-term-routes.ts";
import type { Handlers } from "./server.ts";
import type { Account, State } from "./state.ts";

type Rollout = { startsOn: string; endsOn: string | null; examTermId: string | null };

const kept = new WeakMap<State, Map<string, Rollout>>();
const isAdmin = (account: Account | null): boolean =>
  account?.roles.includes("institution_admin") ?? false;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const dayExists = (day: string): boolean => {
  const parsed = new Date(`${day}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
};
const inRange = (day: string): boolean => day >= "2000-01-01" && day <= "2099-12-31";

const zagrebDay = (now: Date): string =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Zagreb",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);

function stateOf(rollout: Rollout | undefined, today: string) {
  if (rollout === undefined) return "none" as const;
  if (rollout.startsOn > today) return "planned" as const;
  if (rollout.endsOn !== null && rollout.endsOn < today) return "finished" as const;
  return "active" as const;
}

export const COURSE_ROLLOUT_HANDLERS: Handlers = {
  "institution.course-rollouts.get": ({ state, account, query, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    if (!isAdmin(account)) return { error: "forbidden" };
    const today = zagrebDay(now);
    const dates = kept.get(state) ?? new Map<string, Rollout>();
    const courses = [...state.courses]
      .sort(
        (a, b) =>
          a.name.localeCompare(b.name) ||
          a.academicYear.localeCompare(b.academicYear) ||
          a.id.localeCompare(b.id),
      )
      .map((course) => {
        const date = dates.get(course.id);
        return {
          courseId: course.id,
          courseName: course.name,
          academicYear: course.academicYear,
          startsOn: date?.startsOn ?? null,
          endsOn: date?.endsOn ?? null,
          examTermId: date?.examTermId ?? null,
          state: stateOf(date, today),
        };
      });
    return { status: 200, body: { courses } };
  },
  "institution.course-rollout.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (!isAdmin(account)) return { error: "forbidden" };
    const { startsOn, endsOn, examTermId } = body as Rollout;
    if (
      !dayExists(startsOn) ||
      !inRange(startsOn) ||
      (endsOn !== null && (!dayExists(endsOn) || !inRange(endsOn) || endsOn < startsOn))
    ) {
      return { error: "invalid_input" };
    }
    if (!UUID.test(params.courseId) || !state.courses.some((c) => c.id === params.courseId)) {
      return { error: "not_found" };
    }
    if (examTermId !== null && !isStandingFacultyExamTerm(state, examTermId)) {
      return { error: "not_found" };
    }
    const dates = kept.get(state) ?? new Map<string, Rollout>();
    dates.set(params.courseId, { startsOn, endsOn, examTermId });
    kept.set(state, dates);
    return { status: 204 };
  },
  "institution.course-rollout.delete": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (!isAdmin(account)) return { error: "forbidden" };
    const dates = kept.get(state);
    if (dates === undefined || !dates.delete(params.courseId)) return { error: "not_found" };
    return { status: 204 };
  },
};
