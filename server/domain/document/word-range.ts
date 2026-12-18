/**
 * IDE-F3-SRV-PREDAJA-BLOK (Daniel 17. 12. 2026, Ductus#2074 c.7807481355):
 * the word range of an assignment version against the word count of the
 * submitted revision (documentWordCount, the editor's own count; footnotes
 * are not counted). Both bounds block; a null bound is no bound. Only the
 * third major of the submission (submission.submit-third.post) refuses on it;
 * the format rules elsewhere stay a reading aid.
 */

/** The bounds of a version: whole words from 1, or null for no bound. */
export type WordRange = { readonly wordMin: number | null; readonly wordMax: number | null };

export type WordRangeRule = "word_min" | "word_max";

/** One bound the count does not meet: the bound and the count, nothing else. */
export type UnmetWordRule = {
  readonly rule: WordRangeRule;
  readonly required: number;
  readonly actual: number;
};

/**
 * The bounds `actual` does not meet, word_min before word_max; empty when it
 * meets both. A count equal to a bound meets it.
 */
export function unmetWordRange(actual: number, range: WordRange): UnmetWordRule[] {
  const unmet: UnmetWordRule[] = [];
  if (range.wordMin !== null && actual < range.wordMin)
    unmet.push({ rule: "word_min", required: range.wordMin, actual });
  if (range.wordMax !== null && actual > range.wordMax)
    unmet.push({ rule: "word_max", required: range.wordMax, actual });
  return unmet;
}
