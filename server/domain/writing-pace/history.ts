import { daysBetween, isCalendarDay, nextDay } from "./days.ts";

/** The word count of one saved version and the day it was saved on. */
export type WordsPoint = {
  readonly day: string;
  readonly revision: number;
  readonly words: number;
};

export type WordsDay = {
  readonly day: string;
  /** The words at the end of the day: the last version of the day, or the day before when none. */
  readonly words: number;
  /** `words` minus the words at the end of the day before; negative when the student cut text. */
  readonly change: number;
};

/** The longest stretch of days one history covers. */
export const MAX_HISTORY_DAYS = 400;

export type WordsHistory =
  | { readonly status: "ok"; readonly days: readonly WordsDay[] }
  | { readonly status: "invalid_input" };

function isPoint(value: unknown): value is WordsPoint {
  if (typeof value !== "object" || value === null) return false;
  const point = value as Partial<Record<keyof WordsPoint, unknown>>;
  return (
    isCalendarDay(point.day) &&
    typeof point.revision === "number" &&
    Number.isSafeInteger(point.revision) &&
    point.revision >= 0 &&
    typeof point.words === "number" &&
    Number.isSafeInteger(point.words) &&
    point.words >= 0
  );
}

/**
 * The words by day from `from` to `to` (both included), out of the versions
 * already saved. The last version of a day (highest revision) says where the
 * day ended; a day with no version keeps the day before, so the history has
 * one entry per day and no gaps. Versions before `from` give the starting count, those
 * after `to` are ignored. Nothing here is a judgement about how much, or how
 * little, was written.
 */
export function wordsHistory(
  points: readonly WordsPoint[],
  from: string,
  to: string,
): WordsHistory {
  const span = daysBetween(from, to);
  if (span === null || span < 0 || span >= MAX_HISTORY_DAYS || !points.every(isPoint)) {
    return { status: "invalid_input" };
  }
  const lastOfDay = new Map<string, WordsPoint>();
  let before: WordsPoint | undefined;
  for (const point of points) {
    if (point.day < from) {
      if (
        before === undefined ||
        point.day > before.day ||
        (point.day === before.day && point.revision > before.revision)
      ) {
        before = point;
      }
    } else if (point.day <= to) {
      const held = lastOfDay.get(point.day);
      if (held === undefined || point.revision > held.revision) lastOfDay.set(point.day, point);
    }
  }
  const days: WordsDay[] = [];
  let carried = before?.words ?? 0;
  for (let day = from, n = 0; n <= span; day = nextDay(day), n += 1) {
    const words = lastOfDay.get(day)?.words ?? carried;
    days.push({ day, words, change: words - carried });
    carried = words;
  }
  return { status: "ok", days };
}
