// RAZ-2-RECENICE-SRV: a light Croatian stemmer over the folded form (fold.ts). It removes one inflectional ending,
// the longest that leaves a stem of at least three letters, so "istrazivanje", "istrazivanja" and "istrazivanju"
// meet in "istraziv". The endings are those of nouns and adjectives first: verb endings that are also noun forms
// ("-ati" of "rezultati", "-ali" of "materijali") are left out, so nouns stay together and verb forms may not.
// Rules written for this folder, no external list; derivation is left alone ("analiza", "analizirati"). It serves features and key phrases, never a text a person reads.
import { foldHr } from "./fold.ts";

/** Folded endings, longest first; a closed list extended only with a test. */
export const ENDINGS: readonly string[] = [
  "ovima",
  "evima",
  "anjem",
  "enjem",
  "ijama",
  "ijima",
  "ijoj",
  "ijem",
  "ijeg",
  "ijih",
  "ijim",
  "ujemo",
  "ujete",
  "ama",
  "ima",
  "ovi",
  "evi",
  "ova",
  "eva",
  "oga",
  "ome",
  "omu",
  "emu",
  "ega",
  "anje",
  "enje",
  "anja",
  "enja",
  "anju",
  "enju",
  "iji",
  "ija",
  "ije",
  "iju",
  "uje",
  "uju",
  "ujem",
  "ujes",
  "aju",
  "ih",
  "im",
  "om",
  "em",
  "oj",
  "ej",
  "og",
  "eg",
  "ju",
  "a",
  "e",
  "i",
  "o",
  "u",
].sort((x, y) => y.length - x.length);

const MIN_STEM = 3;

/** The stem of one word: folded, and without its longest ending when at least three letters stay. */
export function stemHr(word: string): string {
  const folded = foldHr(word);
  for (const ending of ENDINGS) {
    if (folded.length - ending.length >= MIN_STEM && folded.endsWith(ending))
      return folded.slice(0, -ending.length);
  }
  return folded;
}
