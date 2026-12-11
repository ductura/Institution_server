// Calendar days as "YYYY-MM-DD" strings. The caller decides which day a
// instant falls on (the Europe/Zagreb wall day, `../time`); nothing here reads a clock.

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/u;
const MS_PER_DAY = 86_400_000;

/** The UTC midnight of a real calendar day, or null for anything else ("2026-02-30", "2026-1-5"). */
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

export function isCalendarDay(day: unknown): day is string {
  return dayStart(day) !== null;
}

/** Whole days from `from` to `to` (negative when `to` is earlier), or null when either is no day. */
export function daysBetween(from: string, to: string): number | null {
  const a = dayStart(from);
  const b = dayStart(to);
  return a === null || b === null ? null : Math.round((b - a) / MS_PER_DAY);
}

/** The day after `day`; `day` must be a calendar day. */
export function nextDay(day: string): string {
  const start = dayStart(day);
  if (start === null) throw new RangeError("not a calendar day");
  return new Date(start + MS_PER_DAY).toISOString().slice(0, 10);
}
