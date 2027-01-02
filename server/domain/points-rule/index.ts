// OC-9 and OC-45: the two pieces of arithmetic a teacher may switch on for an
// assignment: the sum of the points of the levels the teacher marked, and the
// deduction a late submission would have under the teacher's rule. Points have
// one decimal, so everything is counted in tenths. Nothing here is a grade: the
// result is shown to the teacher, who decides what to write.

const DAY_SECONDS = 86_400;
const HOUR_SECONDS = 3_600;

/** What the teacher's rule takes from a late submission, in percent of its points. */
export type LateDeduction =
  /** percent for every day begun, never more than 100 together. */
  | { readonly kind: "per_day"; readonly percent: number }
  /** percent once, when the submission is later than afterHours. */
  | { readonly kind: "threshold"; readonly afterHours: number; readonly percent: number };

/** A criterion of the rubric with the level the teacher marked and the points of its levels. */
export type PointsCriterion = {
  readonly id: string;
  readonly level: number | null;
  readonly points: readonly number[] | null;
};
export type PointsSum = {
  readonly points: number;
  readonly max: number;
  /** Criteria with points and without a mark: until they are marked the sum is not whole. */
  readonly missing: readonly string[];
  /** Criteria without points, which the sum leaves out. */
  readonly unscored: readonly string[];
};

const tenths = (points: number): number => Math.round(points * 10);

/** The sum of the marked levels; null when no criterion has points. Weights are not used. */
export function sumPoints(criteria: readonly PointsCriterion[]): PointsSum | null {
  let points = 0;
  let max = 0;
  const missing: string[] = [];
  const unscored: string[] = [];
  for (const criterion of criteria) {
    if (criterion.points === null) {
      unscored.push(criterion.id);
      continue;
    }
    max += Math.max(...criterion.points.map(tenths));
    const marked = criterion.level === null ? undefined : criterion.points[criterion.level];
    if (marked === undefined) missing.push(criterion.id);
    else points += tenths(marked);
  }
  if (unscored.length === criteria.length) return null;
  return { points: points / 10, max: max / 10, missing, unscored };
}

/** The percent the rule takes from a submission late by so many seconds. */
export function latePercent(rule: LateDeduction, lateBySeconds: number): number {
  if (rule.kind === "per_day") {
    return Math.min(100, Math.ceil(lateBySeconds / DAY_SECONDS) * rule.percent);
  }
  return lateBySeconds > rule.afterHours * HOUR_SECONDS ? rule.percent : 0;
}

/** The points left after taking percent of them, rounded to one decimal. */
export function pointsAfter(points: number, percent: number): number {
  const whole = tenths(points);
  return (whole - Math.round((whole * percent) / 100)) / 10;
}
