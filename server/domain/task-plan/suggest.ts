// An automatic plan worked backwards from the deadline and a word goal. Pure: no clock and no I/O;
// the days are Europe/Zagreb calendar days "YYYY-MM-DD" the caller decides (`../time`).

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/u;
const MS_PER_DAY = 86_400_000;

/** The largest goal; the same bound as the writing pace. */
export const MAX_GOAL_WORDS = 1_000_000;
/** The most steps a suggestion has. */
export const MAX_SUGGESTED_STEPS = 10;

export type PlanSuggestionInput = {
  /** The words the finished work should have. */
  readonly wordGoal: number;
  /** The day the student asks on. */
  readonly today: string;
  /** The last day of the deadline. */
  readonly deadlineDay: string;
};

export type PlanSuggestion =
  /** `steps` in day order, the last on the deadline day; `words` is the total of the work by the end of that day. */
  | {
      readonly status: "planned";
      readonly steps: readonly { readonly day: string; readonly words: number }[];
    }
  | { readonly status: "deadline_passed" }
  | { readonly status: "invalid_input" };

function dayStart(day: unknown): number | null {
  if (typeof day !== "string") return null;
  const match = DAY.exec(day);
  if (match === null) return null;
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const at = new Date(Date.UTC(year, month - 1, date));
  if (at.getUTCFullYear() !== year || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== date) {
    return null;
  }
  return at.getTime();
}

function plusDays(start: number, days: number): string {
  return new Date(start + days * MS_PER_DAY).toISOString().slice(0, 10);
}

/**
 * The days from today to the deadline day (both included) get up to MAX_SUGGESTED_STEPS steps, spread
 * evenly and counted from the deadline backwards: the last step is on the deadline day and reaches the
 * goal, each earlier one is a whole number of days before it. The words of step k of n are the goal
 * times k over n, rounded up, so they rise strictly with the goal at least as large as n; a goal
 * smaller than the days makes fewer steps (one word a step at the least).
 */
export function suggestPlanBackwards(input: PlanSuggestionInput): PlanSuggestion {
  const { wordGoal, today, deadlineDay } = input;
  const from = dayStart(today);
  const to = dayStart(deadlineDay);
  if (
    from === null ||
    to === null ||
    !Number.isSafeInteger(wordGoal) ||
    wordGoal < 1 ||
    wordGoal > MAX_GOAL_WORDS
  ) {
    return { status: "invalid_input" };
  }
  const span = Math.round((to - from) / MS_PER_DAY);
  if (span < 0) return { status: "deadline_passed" };
  const days = span + 1;
  const count = Math.min(days, MAX_SUGGESTED_STEPS, wordGoal);
  const steps: { day: string; words: number }[] = [];
  for (let k = 1; k <= count; k += 1) {
    // Back from the last step: step k of count is (count - k) gaps before the deadline day.
    const back = count === 1 ? 0 : Math.round(((count - k) * span) / (count - 1));
    steps.push({ day: plusDays(to, -back), words: Math.ceil((wordGoal * k) / count) });
  }
  return { status: "planned", steps };
}
