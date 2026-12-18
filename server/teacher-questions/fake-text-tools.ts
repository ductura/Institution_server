// Test seam only: a small stand-in for server/text-analysis (RAZ-2, #1736) with the same
// shapes, so the rules are tested before it is on main. It splits after ".", "!" or "?"
// and a space (it knows no abbreviation), folds like foldHr and stems by keeping the first
// six letters. The real tools come from server/text-analysis.
import { type Sentence, type TextTools } from "./text-tools.ts";

const fold = (text: string): string =>
  [...text.normalize("NFD").replace(/\p{M}/gu, "")]
    .map((c) => (c.codePointAt(0) === 0x111 || c.codePointAt(0) === 0x110 ? "dj" : c.toLowerCase()))
    .join("");

function splitSentences(text: string): Sentence[] {
  const points = [...text];
  const out: Sentence[] = [];
  let start = 0;
  const push = (end: number) => {
    let a = start;
    while (a < end && /\s/u.test(points[a]!)) a += 1;
    if (end > a) out.push({ start: a, end, text: points.slice(a, end).join("") });
    start = end;
  };
  points.forEach((c, i) => {
    if (
      /[.!?]/u.test(c) &&
      /\s/u.test(points[i + 1] ?? "") &&
      /\S/u.test(points.slice(i + 1).join(""))
    )
      push(i + 1);
  });
  push(points.length);
  return out;
}

export const fakeTextTools: TextTools = {
  splitSentences,
  fold,
  words: (text) => fold(text).match(/[\p{L}\p{N}]+/gu) ?? [],
  stem: (word) => fold(word).slice(0, 6),
};
