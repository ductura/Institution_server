// RAZ-2-RECENICE-SRV (ductura/.github docs/plan/RAZUMIJEVANJE-RADA-ML.md §4.1): the comparison form of Croatian text.
// Server code holds no letter outside ASCII (lint local/hardcoded-text), so every rule of this folder reads the
// folded form: lower case, diacritics removed (c with caron or acute to c, s and z with caron to s and z), and
// d with stroke written as "dj", the usual ASCII spelling. The original text is never changed or returned from here.

const D_STROKE_SMALL = 0x111;
const D_STROKE_CAPITAL = 0x110;
const MARK = /\p{M}/gu;

/** The folded form of `text`: lower case ASCII for every Croatian letter; other characters stay. */
export function foldHr(text: string): string {
  let out = "";
  for (const char of text.normalize("NFD").replace(MARK, "")) {
    const code = char.codePointAt(0);
    out += code === D_STROKE_SMALL || code === D_STROKE_CAPITAL ? "dj" : char.toLowerCase();
  }
  return out;
}

const WORD = /[\p{L}\p{N}]+/gu;

/** The words of `text` in folded form, in order; punctuation and spaces are no words. */
export function wordsOf(text: string): string[] {
  return foldHr(text).match(WORD) ?? [];
}
