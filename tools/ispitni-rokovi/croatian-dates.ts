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

/** Normalised text and, for each of its characters, the index in the raw text it comes from. */
export type MappedText = { text: string; from: readonly number[] };

function mappedReplace(
  input: MappedText,
  pattern: RegExp,
  replacement: (match: RegExpExecArray) => string,
): MappedText {
  let text = "";
  const from: number[] = [];
  let at = 0;
  const keep = (end: number) => {
    text += input.text.slice(at, end);
    for (let i = at; i < end; i += 1) from.push(input.from[i] ?? 0);
  };
  for (const match of input.text.matchAll(pattern)) {
    const start = match.index;
    keep(start);
    const out = replacement(match);
    for (let i = 0; i < out.length; i += 1) {
      from.push(input.from[start + Math.min(i, match[0].length - 1)] ?? 0);
    }
    text += out;
    at = start + match[0].length;
  }
  keep(input.text.length);
  return { text, from };
}

/**
 * `normalizeText` that also says where each character of the result comes from, so a
 * rule matched on the normalised text can be traced back to the source lines it covers.
 */
export function normalizeMapped(raw: string): MappedText {
  const steps: [RegExp, (m: RegExpExecArray) => string][] = [
    [/[\u00a0\u2007\u202f]/g, () => " "],
    [/[\u2010-\u2015\u2212]/g, () => "–"],
    [/\s+/g, () => " "],
    [/ \./g, () => "."],
    [/(\d\.)\s*[-–]\s*(?=\d)/g, (m) => `${m[1]}–`],
    [/^ | $/g, () => ""],
  ];
  return steps.reduce<MappedText>(
    (mapped, [pattern, replacement]) => mappedReplace(mapped, pattern, replacement),
    { text: raw, from: Array.from({ length: raw.length }, (_, i) => i) },
  );
}

/** Collapse spaces, normalise dashes and remove spaces before a full stop. */
export function normalizeText(raw: string): string {
  return normalizeMapped(raw).text;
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

/** `HH:MM`, or null unless the hour is 0-23 and the minute 0-59. */
export function isoTime(hour: number, minute: number): string | null {
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** A leap year, so a day without a year (`29.2.`) is judged only by its month. */
const ANY_YEAR = 2028;

/**
 * The one check every date and time of a source passes, whichever rule reads it: each
 * date or time written in the text must exist (31 February, 31 June, `25.99 sati` do
 * not). A date without a year is judged by its month alone; its year is checked where
 * a rule gives it one. Returns one problem line per impossible value.
 */
export function impossibleDatesAndTimes(text: string): string[] {
  const flat = normalizeText(text.replace(/\n/g, " "));
  const found: string[] = [];
  const date = (year: number, month: number, day: number, what: string) => {
    if (isoDate(year, month, day) === null) found.push(`nemoguć datum „${what}”`);
  };
  // `1. 10. 2026.`, `22.1.2027.`; `28.12.2026.`
  for (const m of flat.matchAll(/(?<![\d.])(\d{1,2})\. ?(\d{1,2})\. ?(\d{4})(?!\d)/g)) {
    date(Number(m[3]), Number(m[2]), Number(m[1]), m[0]);
  }
  // `25.1.`, `1.–26.2.` without a year (and not followed by one).
  for (const m of flat.matchAll(/(?<![\d.])(\d{1,2})\.(\d{1,2})\.(?! ?\d)/g)) {
    date(ANY_YEAR, Number(m[2]), Number(m[1]), m[0]);
  }
  // The start day of a range takes the month (and year) of its end: `25.–29. 1. 2027.`,
  // `18.–22.1.2027.`, `1.–26.2.`, `od 1. do 5. veljače 2027.`.
  for (const m of flat.matchAll(/(?<![\d.])(\d{1,2})\.–\d{1,2}\. ?(\d{1,2})\.(?: ?(\d{4}))?/g)) {
    date(m[3] !== undefined ? Number(m[3]) : ANY_YEAR, Number(m[2]), Number(m[1]), m[0]);
  }
  const namedRange = new RegExp(
    `od (\\d{1,2})\\. do \\d{1,2}\\. (${MONTH_NAME_PATTERN})(?: (\\d{4}))?`,
    "gi",
  );
  for (const m of flat.matchAll(namedRange)) {
    const month = monthFromName(m[2] ?? "") ?? 0;
    date(m[3] !== undefined ? Number(m[3]) : ANY_YEAR, month, Number(m[1]), m[0]);
  }
  // `5. veljače 2027.`, `31. veljače` (a named month, with or without a year).
  const named = new RegExp(`(?<![\\d.])(\\d{1,2})\\. (${MONTH_NAME_PATTERN})(?: (\\d{4}))?`, "gi");
  for (const m of flat.matchAll(named)) {
    const month = monthFromName(m[2] ?? "") ?? 0;
    date(m[3] !== undefined ? Number(m[3]) : ANY_YEAR, month, Number(m[1]), m[0]);
  }
  // `23.59 sati`, `8:00`, `20:00 sati`, `do 12 sati`.
  for (const m of flat.matchAll(/(?<![\d.:])(\d{1,2})[.:](\d{2})(?: ?sati|(?<=:\d{2}))/g)) {
    if (isoTime(Number(m[1]), Number(m[2])) === null) found.push(`nemoguće vrijeme „${m[0]}”`);
  }
  for (const m of flat.matchAll(/(?<![\d.:])(\d{1,2}) sati/g)) {
    if (isoTime(Number(m[1]), 0) === null) found.push(`nemoguće vrijeme „${m[0]}”`);
  }
  return found;
}
