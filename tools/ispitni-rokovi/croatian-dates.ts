const MONTHS: readonly (readonly [number, string])[] = [
  [1, "siječanj|siječnja"],
  [2, "veljača|veljače"],
  [3, "ožujak|ožujka"],
  [4, "travanj|travnja"],
  [5, "svibanj|svibnja"],
  [6, "lipanj|lipnja"],
  [7, "srpanj|srpnja"],
  [8, "kolovoz|kolovoza"],
  [9, "rujan|rujna"],
  [10, "listopad|listopada"],
  [11, "studeni|studenoga|studenog"],
  [12, "prosinac|prosinca"],
];

export const MONTH_NAME_PATTERN = MONTHS.map(([, names]) => names).join("|");

/** 1-12 for a Croatian month name (any case, nominative or genitive), else null. */
export function monthFromName(name: string): number | null {
  const lower = name.toLowerCase();
  for (const [month, names] of MONTHS) {
    if (names.split("|").includes(lower)) return month;
  }
  return null;
}

/** Collapse spaces, normalise dashes and remove spaces before a full stop. */
export function normalizeText(raw: string): string {
  return raw
    .replace(/[   ]/g, " ")
    .replace(/[‐-―−]/g, "–")
    .replace(/\s+/g, " ")
    .replace(/ \./g, ".")
    .replace(/(\d\.)\s*[-–]\s*(?=\d)/g, "$1–")
    .trim();
}

/** `YYYY-MM-DD`, or null when the day does not exist (e.g. 31 June). */
export function isoDate(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}

export type DateRange = { startsOn: string; endsOn: string };

/**
 * Numeric Croatian range `25.1. – 19.2.2027.`, `18. – 22.1.2027.`, `1. – 26.2.`.
 * The end carries month (and optionally year); the start month defaults to the
 * end month. `contextYear` is used when the text has no year.
 */
export function parseNumericRange(text: string, contextYear?: number): DateRange | null {
  const m = /^(\d{1,2})\.(?:(\d{1,2})\.)?\s*–\s*(\d{1,2})\.(\d{1,2})\.(?:(\d{4})\.?)?$/.exec(
    normalizeText(text),
  );
  if (!m) return null;
  const year = m[5] !== undefined ? Number(m[5]) : contextYear;
  if (year === undefined) return null;
  const endMonth = Number(m[4]);
  const startMonth = m[2] !== undefined ? Number(m[2]) : endMonth;
  const startsOn = isoDate(year, startMonth, Number(m[1]));
  const endsOn = isoDate(year, endMonth, Number(m[3]));
  return startsOn !== null && endsOn !== null ? { startsOn, endsOn } : null;
}

/** `od 1. do 5. veljače 2027.` */
export function parseNamedRange(text: string): DateRange | null {
  const m = new RegExp(
    `^od (\\d{1,2})\\.(?: (${MONTH_NAME_PATTERN}))? do (\\d{1,2})\\. (${MONTH_NAME_PATTERN}) (\\d{4})\\.?$`,
    "i",
  ).exec(normalizeText(text));
  if (!m) return null;
  const endMonth = monthFromName(m[4] ?? "");
  const startMonth = m[2] !== undefined ? monthFromName(m[2]) : endMonth;
  if (endMonth === null || startMonth === null) return null;
  const year = Number(m[5]);
  const startsOn = isoDate(year, startMonth, Number(m[1]));
  const endsOn = isoDate(year, endMonth, Number(m[3]));
  return startsOn !== null && endsOn !== null ? { startsOn, endsOn } : null;
}
