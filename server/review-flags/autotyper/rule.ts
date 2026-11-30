/**
 * The autotyper flag (A1-AUTOTIPKAC-ZASTAVICA; owner's decision C14 of
 * 30. 11. 2026.): a fixed, deterministic rule over the recorded rhythm of
 * typing that marks a work "for review" by its teacher. It is a signal for a
 * person to look, never a penalty, a verdict on authorship or an automatic
 * decision: it blocks nothing and enters no grade or export. There is no model
 * and nothing learned (rule 13): the same bursts always give the same answer.
 *
 * Input is only what the rhythm already holds: the gaps in milliseconds of each
 * burst, no key and no content. A burst is "machine-like" when it is long
 * enough to say something (BURST_MIN gaps) and its gaps are either almost equal
 * (coefficient of variation below CV_MAX) or one gap, within ±REPEAT_TOLERANCE_MS,
 * repeats in more than REPEAT_SHARE of them. The work is for review when at
 * least FLAG_MIN_BURSTS bursts are machine-like. The thresholds are named
 * constants so a trial on invented data can move them, never a guess in code.
 */

/** The fewest gaps a burst needs before its rhythm is judged at all. */
export const BURST_MIN = 30;
/** A burst whose gaps vary less than this (standard deviation / mean) is machine-like. */
export const CV_MAX = 0.15;
/** Two gaps this close in milliseconds count as the same gap. */
export const REPEAT_TOLERANCE_MS = 2;
/** A burst in which one gap repeats in more than this share of its gaps is machine-like. */
export const REPEAT_SHARE = 0.5;
/** The fewest machine-like bursts that mark a work for review. */
export const FLAG_MIN_BURSTS = 2;
/** The name of this rule as it is answered, so a reader knows which rule spoke. */
export const AUTOTYPER_RULE = "rhythm-uniformity-v1";

export type AutotyperFinding = {
  /** Whether the work is marked for the teacher's review. */
  readonly forReview: boolean;
  /** How many bursts were long enough to be judged. */
  readonly burstsChecked: number;
  /** How many of those had a machine-like rhythm. */
  readonly machineLikeBursts: number;
};

const isGap = (gap: unknown): gap is number =>
  typeof gap === "number" && Number.isFinite(gap) && gap >= 0;

/** The largest number of gaps within ±REPEAT_TOLERANCE_MS of one another, on sorted gaps. */
function largestRepeat(sorted: readonly number[]): number {
  let best = 0;
  let start = 0;
  for (let end = 0; end < sorted.length; end += 1) {
    while (sorted[end]! - sorted[start]! > 2 * REPEAT_TOLERANCE_MS) start += 1;
    best = Math.max(best, end - start + 1);
  }
  return best;
}

/**
 * Whether one burst has a machine-like rhythm. A burst shorter than BURST_MIN,
 * or with any gap that is not a whole, finite, non-negative number, is not
 * judged (false).
 */
export function isMachineLikeBurst(gapsMs: readonly unknown[]): boolean {
  if (gapsMs.length < BURST_MIN || !gapsMs.every(isGap)) return false;
  const gaps = gapsMs as readonly number[];
  const mean = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
  if (mean === 0) return true;
  const variance = gaps.reduce((sum, gap) => sum + (gap - mean) ** 2, 0) / gaps.length;
  if (Math.sqrt(variance) / mean < CV_MAX) return true;
  const sorted = [...gaps].sort((a, b) => a - b);
  return largestRepeat(sorted) / gaps.length > REPEAT_SHARE;
}

/** Whether a burst is long enough and well formed enough to be judged. */
const isJudged = (gapsMs: readonly unknown[]): boolean =>
  gapsMs.length >= BURST_MIN && gapsMs.every(isGap);

/** The finding over all bursts of one work; no bursts give no flag. */
export function evaluateAutotyper(
  bursts: readonly { readonly gapsMs: readonly unknown[] }[],
): AutotyperFinding {
  let burstsChecked = 0;
  let machineLikeBursts = 0;
  for (const { gapsMs } of bursts) {
    if (!isJudged(gapsMs)) continue;
    burstsChecked += 1;
    if (isMachineLikeBurst(gapsMs)) machineLikeBursts += 1;
  }
  return { forReview: machineLikeBursts >= FLAG_MIN_BURSTS, burstsChecked, machineLikeBursts };
}
