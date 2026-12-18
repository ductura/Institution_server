/**
 * The review flags of a work against the thresholds of its institution
 * (IDE-F3-SRV-ZASTAVICE-PRAGOVI, Daniel 17. 12. 2026., Ductus#2074
 * c.7807481355; contract proposed by the Lab, c.7817683731).
 *
 * Three fixed, deterministic flags over facts already recorded about how a work
 * came to be: the share of text pasted from an unknown source, how fast the
 * input came (from the recorded rhythm, gaps in milliseconds only) and how few
 * changes the work was written in. Each flag is a signal for the teacher to
 * look, never a verdict on authorship and never a percentage of "AI": no
 * model, nothing learned, nothing blocks and nothing enters a grade or export.
 *
 * Every flag carries the class comparison: the average of the same measure over
 * the students of the same assignment, published only when at least five
 * students have the measure (as the course aggregate, SRV-1704); otherwise it
 * is suppressed here, on the server, and the client never sees a number.
 */

export const REVIEW_FLAGS_RULE = "review-flags-v1";
/** The smallest class whose average is published (SRV-1704). */
export const CLASS_MIN_STUDENTS = 5;
export const REVIEW_FLAG_KINDS = ["pasted", "fast_writing", "few_revisions"] as const;
export type ReviewFlagKind = (typeof REVIEW_FLAG_KINDS)[number];
export const REVIEW_FLAG_STATES = ["in_line", "for_review", "threshold_not_set", "off"] as const;
export type ReviewFlagState = (typeof REVIEW_FLAG_STATES)[number];
export const REVIEW_FLAG_UNITS: Readonly<Record<ReviewFlagKind, ReviewFlagUnit>> = Object.freeze(
  Object.fromEntries([
    ["pasted", "percent"],
    ["fast_writing", "inputs_per_minute"],
    ["few_revisions", "changes"],
  ]) as Record<ReviewFlagKind, ReviewFlagUnit>,
);
export type ReviewFlagUnit = "percent" | "inputs_per_minute" | "changes";

/**
 * The facts of one student's work on the assignment. null is "nothing
 * measured": no text recorded yet, or the rhythm switched off or empty.
 */
export type StudentMeasures = {
  /** The share of text pasted from an unknown source, 0 to 100, one decimal. */
  readonly pastedPercent: number | null;
  /** The median gap between two recorded inputs, in milliseconds. */
  readonly medianGapMs: number | null;
  /** How many changes the text was recorded in. */
  readonly changes: number | null;
};

/** The thresholds of the institution; null where it has set none (there are no defaults). */
export type ReviewFlagThresholds = {
  /** The faculty's threshold of the kind pasted_unknown (work.origin-thresholds). */
  readonly pastedPercent: number | null;
  /** Above this many inputs per minute the work is for review. */
  readonly fastWritingInputsPerMinute: number | null;
  /** Below this many changes the work is for review. */
  readonly fewRevisionsChanges: number | null;
};

export type ClassComparison =
  | { readonly status: "suppressed" }
  | { readonly status: "available"; readonly average: number; readonly students: number };

export type ReviewFlag = {
  readonly kind: ReviewFlagKind;
  readonly measured: number | null;
  readonly unit: ReviewFlagUnit;
  readonly threshold: number | null;
  readonly state: ReviewFlagState;
  readonly classComparison: ClassComparison;
};

const MS_PER_MINUTE = 60_000;

/** Inputs per minute from the median gap; a gap below 1 ms counts as 1 ms. */
export function inputsPerMinute(medianGapMs: number | null): number | null {
  if (medianGapMs === null || !Number.isFinite(medianGapMs) || medianGapMs < 0) return null;
  return Math.round(MS_PER_MINUTE / Math.max(medianGapMs, 1));
}

const oneDecimal = (value: number) => Math.round(value * 10) / 10;

function measureOf(kind: ReviewFlagKind, student: StudentMeasures): number | null {
  if (kind === "pasted") return student.pastedPercent;
  if (kind === "fast_writing") return inputsPerMinute(student.medianGapMs);
  return student.changes;
}

function thresholdOf(kind: ReviewFlagKind, thresholds: ReviewFlagThresholds): number | null {
  if (kind === "pasted") return thresholds.pastedPercent;
  if (kind === "fast_writing") return thresholds.fastWritingInputsPerMinute;
  return thresholds.fewRevisionsChanges;
}

function stateOf(kind: ReviewFlagKind, measured: number | null, threshold: number | null) {
  if (measured === null) return "off" as const;
  if (threshold === null) return "threshold_not_set" as const;
  // A measure equal to the threshold is in line, as in work.origin-thresholds.
  const over = kind === "few_revisions" ? measured < threshold : measured > threshold;
  return over ? ("for_review" as const) : ("in_line" as const);
}

/** The average of the measure over the class, or suppressed below five students. */
export function classComparisonOf(values: readonly (number | null)[]): ClassComparison {
  const measured = values.filter(
    (value): value is number => value !== null && Number.isFinite(value),
  );
  if (measured.length < CLASS_MIN_STUDENTS) return { status: "suppressed" };
  const sum = measured.reduce((total, value) => total + value, 0);
  return {
    status: "available",
    average: oneDecimal(sum / measured.length),
    students: measured.length,
  };
}

/**
 * The three flags in the fixed order of REVIEW_FLAG_KINDS. classmates holds one
 * entry per student of the assignment the caller may read, the owner of the
 * work included.
 */
export function evaluateReviewFlags(
  own: StudentMeasures,
  thresholds: ReviewFlagThresholds,
  classmates: readonly StudentMeasures[],
): ReviewFlag[] {
  return REVIEW_FLAG_KINDS.map((kind) => {
    const measured = measureOf(kind, own);
    const threshold = thresholdOf(kind, thresholds);
    return {
      kind,
      measured,
      unit: REVIEW_FLAG_UNITS[kind],
      threshold,
      state: stateOf(kind, measured, threshold),
      classComparison: classComparisonOf(classmates.map((student) => measureOf(kind, student))),
    };
  });
}
