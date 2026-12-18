// RAZ-2-RECENICE-SRV: one block of text (a paragraph, a heading, a list item) split into sentences, each with its
// range in code points, the unit of evidence.origin_segment and char_length, so a sentence and an origin segment of
// the same block can be laid over each other. Rules only, no model and no Intl (lint local/hardcoded-text): a
// sentence ends at ".", "!", "?" or an ellipsis, with the closing quotes and brackets after it, when a space and
// the start of a new sentence follow. A dot after a known abbreviation or a single letter (an initial, "d.o.o.")
// ends nothing.
import { foldHr } from "./fold.ts";

export type Sentence = { start: number; end: number; text: string };

const ELLIPSIS = 0x2026;
const TERMINAL = new Set([".", "!", "?"]);
const CLOSING = /^[\p{Pf}\p{Pe}"')\]]$/u;
const SPACE = /^\s$/u;
// A new sentence starts with a capital, a digit, an opening quote or bracket, or a dash.
const OPENING = /^[\p{Lu}\p{N}\p{Pi}\p{Ps}"'(\[\p{Pd}]$/u;
const LETTERS = /[\p{L}]+$/u;

/** Folded Croatian abbreviations that end in a dot inside a sentence; closed list, extended with a test. */
export const ABBREVIATIONS: ReadonlySet<string> = new Set([
  "npr",
  "tj",
  "itd",
  "sl",
  "usp",
  "cit",
  "tzv",
  "odn",
  "pogl",
  "str",
  "br",
  "god",
  "st",
  "sv",
  "izd",
  "ur",
  "prev",
  "vol",
  "no",
  "tab",
  "graf",
  "red",
  "mn",
  "dr",
  "prof",
  "doc",
  "mr",
  "sc",
  "dipl",
  "ing",
  "mag",
  "univ",
  "bacc",
  "oec",
  "iur",
  "med",
  "phil",
  "al",
  "cca",
  "min",
  "max",
  "engl",
  "njem",
  "lat",
  "fr",
  "tal",
  "pr",
  "kr",
  "ca",
]);

function endsAbbreviation(points: readonly string[], dot: number): boolean {
  let head = "";
  for (let i = dot - 1; i >= 0 && i > dot - 12; i--) head = points[i] + head;
  const word = LETTERS.exec(head)?.[0];
  if (word === undefined) return false;
  return [...word].length === 1 || ABBREVIATIONS.has(foldHr(word));
}

const isTerminal = (char: string | undefined) =>
  char !== undefined && (TERMINAL.has(char) || char.codePointAt(0) === ELLIPSIS);

/** The sentences of one block, in order, trimmed of spaces; text without an ending is one sentence. */
export function splitSentences(block: string): Sentence[] {
  const points = [...block];
  const out: Sentence[] = [];
  let start = 0;
  const push = (end: number) => {
    let a = start;
    let b = end;
    while (a < b && SPACE.test(points[a]!)) a++;
    while (b > a && SPACE.test(points[b - 1]!)) b--;
    if (b > a) out.push({ start: a, end: b, text: points.slice(a, b).join("") });
    start = end;
  };
  for (let i = 0; i < points.length; i++) {
    if (!isTerminal(points[i])) continue;
    let end = i + 1;
    while (end < points.length && (isTerminal(points[end]) || CLOSING.test(points[end]!))) end++;
    let next = end;
    while (next < points.length && SPACE.test(points[next]!)) next++;
    if (next === points.length) break;
    const spaced = next > end;
    const single = points[i] === "." && end === i + 1;
    if (!spaced || !OPENING.test(points[next]!) || (single && endsAbbreviation(points, i))) {
      i = end - 1;
      continue;
    }
    push(end);
    i = end - 1;
  }
  push(points.length);
  return out;
}
