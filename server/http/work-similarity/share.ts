// PODUDARNOST-IZUZIMANJE-SRV: the share without the excluded sources, from the report alone. The service
// counts a word once however many sources have it, so a word leaves the share only when no other source
// has it; its own counts of a source (the words first found there) cannot say that.
import type { Static } from "@sinclair/typebox";

import type { SimilarityReport } from "../../contracts/index.ts";

type Report = Pick<
  Static<typeof SimilarityReport>,
  "text" | "percent" | "matchedWords" | "countedWords" | "matches" | "notCompared"
>;
export type SimilarityShare = { readonly percent: number; readonly matchedWords: number };

/** As the service rounds: one decimal, a small share is not 0 and a share below the whole is not 100. */
function percentOf(part: number, whole: number): number {
  if (part === 0 || whole === 0) return 0;
  const percent = Math.round((1000 * part) / whole) / 10;
  if (percent === 0) return 0.1;
  return percent === 100 && part < whole ? 99.9 : percent;
}

export function shareWithout(report: Report, excluded: ReadonlySet<string>): SimilarityShare {
  const { text, matches, notCompared, matchedWords, countedWords } = report;
  if (!matches.some(({ sourceId }) => excluded.has(sourceId))) {
    return { percent: report.percent, matchedWords };
  }
  // By place in the text: 1 a source that counts has it, 2 only excluded ones do, 0 nobody or not compared.
  const has = new Uint8Array(text.length);
  const counted = matches.filter(({ category }) => category !== "correctly-cited");
  for (const [mark, left] of [
    [2, true],
    [1, false],
  ] as const) {
    for (const match of counted) {
      if (excluded.has(match.sourceId) !== left) continue;
      for (const { start, end } of match.same) has.fill(mark, start, end);
    }
  }
  for (const { start, end } of notCompared) has.fill(0, start, end);
  let gone = 0;
  for (const word of text.matchAll(/[\p{L}\p{N}\p{M}\p{Cf}]+/gu)) if (has[word.index] === 2) gone++;
  const left = Math.max(0, matchedWords - gone);
  return { percent: percentOf(left, countedWords), matchedWords: left };
}
