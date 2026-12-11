import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";

// SRV-TEMPO-PISANJA-RUTA: the student's writing pace on the dev fake server. A student of the
// assignment's course reads the scope and deadline of the assignment and, for a text, zero words
// on each of the last 30 days (the fake keeps no word counts of versions); anyone else, an
// unknown and a foreign assignment read the same 404. The real rules are
// 20261222230000_writing_pace.sql and server/database/writing-pace.

const HISTORY_DAYS = 30;
const DAY_MS = 86_400_000;

/** The Europe/Zagreb calendar day of an instant. */
function zagrebDay(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Zagreb",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

function dayNumber(day: string): number {
  return Date.parse(`${day}T00:00:00Z`) / DAY_MS;
}

function kindOf(state: State, assignmentId: string): string {
  const content = state.assignments.find((a) => a.id === assignmentId)?.content as
    { documentKind?: unknown } | undefined;
  return typeof content?.documentKind === "string" ? content.documentKind : "text";
}

export const WRITING_PACE_HANDLERS: Handlers = {
  "student.assignment-writing-pace.get": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = state.assignments.find((a) => a.id === params.assignmentId);
    const course = state.courses.find((c) => c.id === assignment?.courseId);
    if (
      assignment === undefined ||
      course === undefined ||
      !course.studentIds.includes(account.id)
    ) {
      return { error: "not_found" };
    }
    const { wordMin, wordMax, dueAt } = assignment.content;
    const due = new Date(dueAt);
    const today = zagrebDay(now);
    const deadlineDay = zagrebDay(due);
    const text = kindOf(state, assignment.id) === "text";
    const history = text
      ? Array.from({ length: HISTORY_DAYS }, (_, i) => ({
          day: new Date((dayNumber(today) - (HISTORY_DAYS - 1 - i)) * DAY_MS)
            .toISOString()
            .slice(0, 10),
          words: 0,
          change: 0,
        }))
      : [];
    const target = wordMin ?? wordMax;
    const ahead = dayNumber(deadlineDay) - dayNumber(today);
    const pace = !text
      ? { status: "unavailable" as const }
      : target === null
        ? { status: "no_scope" as const }
        : ahead < 0
          ? { status: "deadline_passed" as const, remainingWords: target }
          : {
              status: "planned" as const,
              wordsPerDay: Math.ceil(target / (ahead + 1)),
              remainingWords: target,
              daysLeft: ahead + 1,
            };
    return {
      status: 200,
      body: {
        scope: { wordMin, wordMax },
        dueAt: due.toISOString(),
        deadlineDay,
        today,
        wordsNow: text ? 0 : null,
        pace,
        history,
      },
    };
  },
};
