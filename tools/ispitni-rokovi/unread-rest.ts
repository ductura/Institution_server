import { normalizeMapped } from "./croatian-dates.ts";

/**
 * Fail closed after a rule recognised an entry: what the rule did not consume must never
 * vanish. Shared by every extractor so that a restriction written before, after or under
 * a recognised entry (`(samo za diplomske studije)`) sends the source to a person instead
 * of publishing a broader applicability than the source states.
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

/**
 * Words that narrow or widen who an entry applies to. Common to all sources; a source
 * whose surrounding text never uses them may add its own (semester, programme, year).
 */
export const RESTRICTION_WORDS =
  /\bsamo\b|isključivo|vrijed|\bva[žz][ie]\b|\bosim\b|\bizuzev|odnos[ie] se na|\bne odnosi/i;

/** Anything but blanks and punctuation is source text that a person must read. */
const MEANINGFUL = /[\p{L}\p{N}]/u;

export type Unread = {
  /**
   * `rest`: on a line of a recognised entry, before or after it.
   * `continuation`: the line right under an entry does not start a new item.
   * `restriction`: a line no rule read names a restriction.
   */
  kind: "rest" | "continuation" | "restriction";
  text: string;
};

export type UnreadOptions = {
  /** How a line that starts a new item begins; any other line under an entry continues it. */
  nextLineStarts?: RegExp;
  /** Restriction vocabulary for lines no rule read. */
  restriction?: RegExp;
};

const global = (pattern: RegExp) =>
  pattern.global ? pattern : new RegExp(pattern.source, `${pattern.flags}g`);

const tidy = (text: string) => text.replace(/\s+/g, " ").trim();

/** Text of `flat` that the `patterns` leave unread, where it may change what they read. */
export function findUnread(
  flat: FlatText,
  patterns: readonly RegExp[],
  options: UnreadOptions = {},
): Unread[] {
  const consumed = new Uint8Array(flat.text.length);
  const touched = new Set<number>();
  for (const pattern of patterns) {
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
  const order = [...lines.keys()].sort((a, b) => a - b);
  order.forEach((l, index) => {
    const text = tidy(lines.get(l) ?? "");
    if (touched.has(l)) {
      if (MEANINGFUL.test(text)) found.push({ kind: "rest", text });
      return;
    }
    if (text === "") return;
    const previous = order[index - 1];
    if (
      options.nextLineStarts !== undefined &&
      previous !== undefined &&
      touched.has(previous) &&
      !options.nextLineStarts.test(text)
    ) {
      found.push({ kind: "continuation", text });
    } else if (options.restriction?.test(text) === true) {
      found.push({ kind: "restriction", text });
    }
  });
  return found;
}

/** Quoted source text in a problem is cut, so a report stays readable. */
const quote = (text: string) => (text.length > 160 ? `${text.slice(0, 157)}…` : text);

/** One problem line per unread piece, in the same words for every source. */
export function describeUnread(label: string, unread: Unread): string {
  const what = {
    rest: "ostatak retka uz prepoznati unos nije prepoznat",
    continuation: "redak ispod prepoznatog unosa nije prepoznat",
    restriction: "redak s ograničenjem nije prepoznat",
  }[unread.kind];
  return `${label}: ${what}: „${quote(unread.text)}”`;
}
