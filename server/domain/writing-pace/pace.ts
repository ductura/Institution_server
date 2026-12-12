import { daysBetween, isCalendarDay } from "./days.ts";

/** The largest scope the pace accepts; the same bound as a document the server keeps. */
export const MAX_SCOPE_WORDS = 1_000_000;

export type PaceInput = {
  /** The scope of the assignment in words (the teacher's target). */
  readonly scopeWords: number;
  /** The words of the work now, the editor's count (`documentWordCount`). */
  readonly wordsNow: number;
  /** The day the student asks on. */
  readonly today: string;
  /** The last day of the deadline. */
  readonly deadlineDay: string;
};

export type Pace =
  /** `wordsPerDay` words on each of `daysLeft` days (today and the deadline day included) reach the scope. */
  | {
      readonly status: "planned";
      readonly wordsPerDay: number;
      readonly remainingWords: number;
      readonly daysLeft: number;
    }
  /** The scope is already reached; nothing is asked for. */
  | { readonly status: "reached" }
  /** The deadline day is before today: there is no plan, and nothing is said about the student. */
  | { readonly status: "deadline_passed"; readonly remainingWords: number }
  | { readonly status: "invalid_input" };

function isCount(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

/**
 * The scope and the deadline as N words a day: the words still missing,
 * spread over the days left, rounded up so the plan never ends short.
 *
 * A reading aid for the student. It is not a duty, never blocks anything and
 * never decides about the work; the teacher sees the same figure.
 */
export function dailyWordTarget(input: PaceInput): Pace {
  const { scopeWords, wordsNow, today, deadlineDay } = input;
  if (
    !isCount(scopeWords, MAX_SCOPE_WORDS) ||
    scopeWords === 0 ||
    !isCount(wordsNow, Number.MAX_SAFE_INTEGER) ||
    !isCalendarDay(today) ||
    !isCalendarDay(deadlineDay)
  ) {
    return { status: "invalid_input" };
  }
  const remainingWords = Math.max(0, scopeWords - wordsNow);
  if (remainingWords === 0) return { status: "reached" };
  const ahead = daysBetween(today, deadlineDay);
  if (ahead === null) return { status: "invalid_input" };
  if (ahead < 0) return { status: "deadline_passed", remainingWords };
  const daysLeft = ahead + 1;
  return {
    status: "planned",
    wordsPerDay: Math.ceil(remainingWords / daysLeft),
    remainingWords,
    daysLeft,
  };
}
