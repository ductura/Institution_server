import { normalizeMapped, normalizeText } from "./croatian-dates.ts";

/**
 * Whitelist reading, shared by every extractor: a source is accepted only when each of its
 * lines is read completely, either by a rule that extracts an entry or by a rule for text
 * known to carry no calendar data. Anything else, wherever it is and whatever it says,
 * goes to a person. Nothing is judged by keywords, so a restriction in words no rule
 * foresaw (`Isključivo za redovite studente.`) can never vanish silently.
 */

/** Normalised text (as `normalizeText`) and the source line of each of its characters. */
export type FlatText = { text: string; line: readonly number[] };

export function flatten(raw: string): FlatText {
  const { text, from } = normalizeMapped(raw);
  const lineAt: number[] = [];
  let line = 0;
  for (const char of raw.split("")) {
    lineAt.push(line);
    if (char === "\n") line += 1;
  }
  return { text, line: from.map((index) => lineAt[index] ?? line) };
}

/** What may stay of a line around a read entry: blanks and plain separators only. */
const SEPARATORS = /^[\s.,;:]*$/;

export type Unread = {
  /**
   * `rest`: on a line of a read entry, before, after or between what the rules read.
   * `unknown`: a line that no rule reads at all.
   */
  kind: "rest" | "unknown";
  text: string;
};

export type Whitelist = {
  /**
   * Entries read on the normalised text, where a line break is a blank, so an entry may
   * wrap over several source lines (a PDF wraps long lines). They must be exact: a rule
   * that skips over arbitrary text would accept that text unread.
   */
  entries?: readonly RegExp[];
  /** Whole source lines (normalised) known to carry no calendar data, matched in full. */
  lines?: readonly RegExp[];
};

const global = (pattern: RegExp) =>
  pattern.global ? pattern : new RegExp(pattern.source, `${pattern.flags}g`);

const whole = (pattern: RegExp) =>
  new RegExp(`^(?:${pattern.source})$`, pattern.flags.replace(/[gy]/g, ""));

const tidy = (text: string) => text.replace(/\s+/g, " ").trim();

/** Every piece of `raw` that the whitelist does not read completely. */
export function findUnread(raw: string, whitelist: Whitelist): Unread[] {
  const flat = flatten(raw);
  const known = new Set<number>();
  const lineTexts = raw.split("\n").map(normalizeText);
  const linePatterns = (whitelist.lines ?? []).map(whole);
  lineTexts.forEach((text, l) => {
    if (text !== "" && linePatterns.some((pattern) => pattern.test(text))) known.add(l);
  });

  const consumed = new Uint8Array(flat.text.length);
  const touched = new Set<number>();
  for (const pattern of whitelist.entries ?? []) {
    for (const match of flat.text.matchAll(global(pattern))) {
      if (match[0] === "") continue;
      const start = match.index;
      const end = start + match[0].length;
      consumed.fill(1, start, end);
      for (let l = flat.line[start] ?? 0; l <= (flat.line[end - 1] ?? 0); l += 1) touched.add(l);
    }
  }
  // Characters of the normalised text grouped by source line, consumed ones as a blank.
  const lines = new Map<number, string>();
  for (let i = 0; i < flat.text.length; i += 1) {
    const l = flat.line[i] ?? 0;
    lines.set(l, (lines.get(l) ?? "") + (consumed[i] ? " " : (flat.text[i] ?? "")));
  }
  const found: Unread[] = [];
  for (const l of [...lines.keys()].sort((a, b) => a - b)) {
    if (known.has(l)) continue;
    const text = tidy(lines.get(l) ?? "");
    if (SEPARATORS.test(text)) continue;
    found.push({ kind: touched.has(l) ? "rest" : "unknown", text });
  }
  return found;
}

/** Quoted source text in a problem is cut, so a report stays readable. */
const quote = (text: string) => (text.length > 160 ? `${text.slice(0, 157)}…` : text);

/** One problem line per unread piece, in the same words for every source. */
export function describeUnread(label: string, unread: Unread): string {
  const what = {
    rest: "ostatak retka uz prepoznati unos nije prepoznat",
    unknown: "redak nije prepoznat",
  }[unread.kind];
  return `${label}: ${what}: „${quote(unread.text)}”`;
}
