// The ranking learns from the teachers' choices only: how many suggestions of each kind
// were accepted and how many rejected. No text of any work is kept or read here
// (PITANJA-ZA-NASTAVNIKA-BEZ-AI phase 1; learning on real works is RAZ-8, held until
// its legal basis is in place).
import { QUESTION_KINDS, type QuestionCandidate, type QuestionKind } from "./kinds.ts";

/** How often the teachers accepted and rejected suggestions of one kind. */
export type KindFeedback = { accepted: number; rejected: number };
export type Feedback = Partial<Record<QuestionKind, KindFeedback>>;

export const DEFAULT_LIMIT = 10;
/** At most this many questions of one kind, so the list is not all of one rule. */
export const DEFAULT_PER_KIND = 3;

const count = (n: number): number => (Number.isSafeInteger(n) && n > 0 ? n : 0);
/** A bound that is not an integer (NaN, a fraction, Infinity) is its default, so it never lifts the cap; below 0 is 0. */
const bound = (n: number, fallback: number): number =>
  Number.isSafeInteger(n) ? Math.max(0, n) : fallback;

/**
 * The share of accepted suggestions of a kind with one accepted and one rejected added
 * (Laplace smoothing): 0.5 for a kind with no feedback, never exactly 0 or 1. A count that
 * is not a non-negative integer counts as 0.
 */
export function acceptance(feedback: KindFeedback | undefined): number {
  const accepted = count(feedback?.accepted ?? 0);
  const rejected = count(feedback?.rejected ?? 0);
  return (accepted + 1) / (accepted + rejected + 2);
}

/** Adds one choice of a teacher to the counts; the input is not changed. */
export function recordChoice(feedback: Feedback, kind: QuestionKind, accepted: boolean): Feedback {
  const known = feedback[kind] ?? { accepted: 0, rejected: 0 };
  const next = accepted
    ? { accepted: count(known.accepted) + 1, rejected: count(known.rejected) }
    : { accepted: count(known.accepted), rejected: count(known.rejected) + 1 };
  return { ...feedback, [kind]: next };
}

/**
 * The candidates to show, best first: by acceptance of their kind, then by the kind's
 * precedence, then by place in the work. The same input always gives the same order.
 * A `limit` or `perKind` that is not an integer is taken as its default; one below 0 as 0.
 */
export function rankCandidates(
  candidates: readonly QuestionCandidate[],
  feedback: Feedback,
  limit: number = DEFAULT_LIMIT,
  perKind: number = DEFAULT_PER_KIND,
): QuestionCandidate[] {
  const order = (k: QuestionKind) => QUESTION_KINDS.indexOf(k);
  const sorted = [...candidates].sort(
    (a, b) =>
      acceptance(feedback[b.kind]) - acceptance(feedback[a.kind]) ||
      order(a.kind) - order(b.kind) ||
      a.anchor.block - b.anchor.block ||
      a.anchor.start - b.anchor.start,
  );
  const most = bound(limit, DEFAULT_LIMIT);
  const mostOfKind = bound(perKind, DEFAULT_PER_KIND);
  const used = new Map<QuestionKind, number>();
  const out: QuestionCandidate[] = [];
  for (const c of sorted) {
    if (out.length >= most) break;
    const n = used.get(c.kind) ?? 0;
    if (n >= mostOfKind) continue;
    used.set(c.kind, n + 1);
    out.push(c);
  }
  return out;
}
