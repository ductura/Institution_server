// RAZ-3-MODEL: the features of one sentence for the sentence-role model.
// Text only (plan RAZUMIJEVANJE-RADA-ML §3.2): the words of the sentence, its
// place in the block and the role given to the sentence before it. Nothing
// about how or when the text was written ever enters.
import { stemHr, wordsOf } from "../index.ts";

import labels from "./labels.json" with { type: "json" };

/**
 * The sentence roles of plan §4.1, in a fixed order (ties go to the earlier
 * one). Kept in labels.json because one role name reads as Croatian words to
 * the interface-text lint, and these names are data shared with the corpus.
 */
export const ROLE_LABELS: readonly string[] = Object.freeze([...labels]);

export type RoleLabel = string;

/** One sentence in its block: its text, its index from 0 and how many sentences the block has. */
export type SentenceInBlock = { text: string; index: number; count: number };

// A reference written in the sentence: "(Name, 2019)", "et al.", "[12]".
const CITATION = /\([^()]*\b(1[89]|20)\d{2}[a-z]?\)|\bet al\.|\[\d+(?:[,-]\s?\d+)*\]/u;
const YEAR = /\b(1[5-9]|20)\d{2}\b/u;
const DIGIT = /\d/u;

function lengthBucket(words: number): string {
  if (words < 5) return "len:xs";
  if (words < 10) return "len:s";
  if (words < 20) return "len:m";
  if (words < 35) return "len:l";
  return "len:xl";
}

/**
 * The feature names of one sentence, without repeats, in a fixed order.
 * `previous` is the role of the sentence before it in the block, or null for
 * the first one; while learning it is the corpus label, while predicting the
 * model's own label for that sentence.
 */
export function sentenceFeatures(sentence: SentenceInBlock, previous: RoleLabel | null): string[] {
  const stems = wordsOf(sentence.text).map(stemHr);
  const out = new Set<string>(["bias"]);
  for (const s of stems) out.add(`s:${s}`);
  for (let i = 0; i + 1 < stems.length; i++) out.add(`s2:${stems[i]}_${stems[i + 1]}`);
  if (stems.length > 0) out.add(`first:${stems[0]}`);
  if (stems.length > 1) out.add(`first2:${stems[0]}_${stems[1]}`);
  if (DIGIT.test(sentence.text)) out.add("num");
  if (sentence.text.includes("%")) out.add("pct");
  if (YEAR.test(sentence.text)) out.add("year");
  if (CITATION.test(sentence.text)) out.add("cit");
  out.add(lengthBucket(stems.length));
  if (sentence.index === 0) out.add("pos:first");
  if (sentence.index === sentence.count - 1) out.add("pos:last");
  out.add(`pos:q${Math.min(3, Math.floor((4 * sentence.index) / Math.max(1, sentence.count)))}`);
  out.add(`prev:${previous ?? "none"}`);
  return [...out];
}
