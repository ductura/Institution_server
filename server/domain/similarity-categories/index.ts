// SLICNOST-KATEGORIJE-SRV: the categories of a match in a similarity report.
// A match is a run of MIN_MATCH_WORDS or more words in a row that a segment of
// the work shares with a reference text (a source of the work, or an earlier
// work of the same student). Each run gets exactly one category:
//   - "correctly-cited":      the run stands in quotation marks and a reference follows;
//   - "cited-without-quotes": a reference follows, but the run is not in quotation marks;
//   - "uncited":              neither quotation marks with a reference nor a reference;
//   - "own-earlier":          the reference text is an earlier work of the same student.
// Pure: no I/O, no clock, no model. There is no total percentage: the result is
// a list of matches by category and place in the text, and a count per category.
// A match is a fact about the text, not evidence of authorship or of copying.
import { matchWords, MIN_MATCH_WORDS } from "../assistant-match/index.ts";

export const SIMILARITY_CATEGORIES = [
  "correctly-cited",
  "cited-without-quotes",
  "uncited",
  "own-earlier",
] as const;
export type SimilarityCategory = (typeof SIMILARITY_CATEGORIES)[number];

export type SimilaritySegment = { readonly ref: string; readonly text: string };
export type SimilarityReference = {
  readonly id: string;
  readonly kind: "source" | "own-earlier";
  readonly text: string;
};
export type SimilarityMatch = {
  readonly segmentRef: string;
  readonly referenceId: string;
  readonly category: SimilarityCategory;
  readonly runWords: number;
  /** Place in the segment text: UTF-16 offsets, end exclusive. */
  readonly start: number;
  readonly end: number;
};
export type SimilarityReport = {
  readonly matches: readonly SimilarityMatch[];
  readonly counts: Readonly<Record<SimilarityCategory, number>>;
};

type Word = { word: string; start: number; end: number };

function wordsWithPlace(text: string): Word[] {
  const out: Word[] = [];
  const value = text.normalize("NFC");
  for (const m of value.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
    // A hyphen splits a word, as in matchWords; the pattern already does.
    out.push({ word: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length });
  }
  return out;
}

const OPEN_QUOTE = /[„"“«‚'‘»]\s*$/u;
const CLOSE_QUOTE = /^\s*[”"“»‘'’«]/u;
const REFERENCE_WINDOW = 160;
// (Author 2020), (Author, 2020, p. 5), (Autor i Autor 2020: 12), [3], [3, 5-7]
const REFERENCE =
  /^[\s”"“»’']*(?:\([^()]{1,120}?\b(?:1[5-9]|20)\d{2}[a-z]?\b[^()]{0,60}\)|\[\d{1,4}(?:\s*[,–-]\s*\d{1,4})*\]|\^\d{1,3}|[¹²³⁴⁵⁶⁷⁸⁹⁰]+)/u;

/** Whether the run text[start,end) is in quotation marks. */
function quoted(text: string, start: number, end: number): boolean {
  return (
    OPEN_QUOTE.test(text.slice(Math.max(0, start - 3), start)) &&
    CLOSE_QUOTE.test(text.slice(end, end + 4))
  );
}
function referenced(text: string, end: number): boolean {
  return REFERENCE.test(text.slice(end, end + REFERENCE_WINDOW));
}

/** All maximal runs of at least MIN_MATCH_WORDS words the segment shares with the reference. */
function runs(segment: Word[], reference: string[]): { from: number; length: number }[] {
  const n = MIN_MATCH_WORDS;
  if (segment.length < n || reference.length < n) return [];
  const grams = new Map<string, number[]>();
  for (let j = 0; j + n <= reference.length; j++) {
    const key = reference.slice(j, j + n).join(" ");
    const at = grams.get(key);
    if (at === undefined) grams.set(key, [j]);
    else at.push(j);
  }
  const found: { from: number; length: number }[] = [];
  let i = 0;
  while (i + n <= segment.length) {
    const key = segment
      .slice(i, i + n)
      .map((w) => w.word)
      .join(" ");
    let best = 0;
    for (const j of grams.get(key) ?? []) {
      let length = n;
      while (
        i + length < segment.length &&
        j + length < reference.length &&
        segment[i + length]!.word === reference[j + length]
      )
        length++;
      if (length > best) best = length;
    }
    if (best >= n) {
      found.push({ from: i, length: best });
      i += best;
    } else i++;
  }
  return found;
}

export function categorizeSimilarity(
  segments: readonly SimilaritySegment[],
  references: readonly SimilarityReference[],
): SimilarityReport {
  const prepared = references.map((r) => ({ ref: r, words: matchWords(r.text) }));
  const matches: SimilarityMatch[] = [];
  for (const segment of segments) {
    const text = segment.text.normalize("NFC");
    const words = wordsWithPlace(text);
    for (const { ref, words: refWords } of prepared) {
      for (const run of runs(words, refWords)) {
        const start = words[run.from]!.start;
        const end = words[run.from + run.length - 1]!.end;
        let category: SimilarityCategory;
        if (ref.kind === "own-earlier") category = "own-earlier";
        else {
          const isQuoted = quoted(text, start, end);
          const hasRef = referenced(text, end);
          category = hasRef ? (isQuoted ? "correctly-cited" : "cited-without-quotes") : "uncited";
        }
        matches.push({
          segmentRef: segment.ref,
          referenceId: ref.id,
          category,
          runWords: run.length,
          start,
          end,
        });
      }
    }
  }
  matches.sort((a, b) => a.start - b.start || a.segmentRef.localeCompare(b.segmentRef));
  const counts: Record<SimilarityCategory, number> = {
    "correctly-cited": 0,
    "cited-without-quotes": 0,
    uncited: 0,
    "own-earlier": 0,
  };
  for (const m of matches) counts[m.category]++;
  return { matches, counts };
}
