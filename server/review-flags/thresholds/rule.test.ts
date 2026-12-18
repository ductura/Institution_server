// The review flags against the thresholds of the institution, and the class average.
import { describe, expect, it } from "vitest";

import {
  classComparisonOf,
  evaluateReviewFlags,
  inputsPerMinute,
  type ReviewFlagThresholds,
  type StudentMeasures,
} from "./index.ts";

const NONE: ReviewFlagThresholds = {
  pastedPercent: null,
  fastWritingInputsPerMinute: null,
  fewRevisionsChanges: null,
};
const SET: ReviewFlagThresholds = {
  pastedPercent: 20,
  fastWritingInputsPerMinute: 400,
  fewRevisionsChanges: 10,
};
const student = (
  pastedPercent: number | null,
  medianGapMs: number | null,
  changes: number | null,
): StudentMeasures => ({ pastedPercent, medianGapMs, changes });

const byKind = (flags: ReturnType<typeof evaluateReviewFlags>) =>
  Object.fromEntries(flags.map((flag) => [flag.kind, flag]));

describe("inputsPerMinute", () => {
  it("turns the median gap into inputs per minute", () => {
    expect(inputsPerMinute(150)).toBe(400);
    expect(inputsPerMinute(149)).toBe(403);
    expect(inputsPerMinute(0)).toBe(60_000);
    expect(inputsPerMinute(0.2)).toBe(60_000);
  });

  it("has no measure without a gap", () => {
    expect(inputsPerMinute(null)).toBeNull();
    expect(inputsPerMinute(-5)).toBeNull();
    expect(inputsPerMinute(Number.NaN)).toBeNull();
  });
});

describe("evaluateReviewFlags", () => {
  it("answers the three flags in the fixed order with their units", () => {
    const flags = evaluateReviewFlags(student(5, 300, 40), SET, []);
    expect(flags.map((flag) => [flag.kind, flag.unit])).toEqual([
      ["pasted", "percent"],
      ["fast_writing", "inputs_per_minute"],
      ["few_revisions", "changes"],
    ]);
  });

  it("is in line at or within every threshold", () => {
    const flags = byKind(evaluateReviewFlags(student(20, 150, 10), SET, []));
    expect(flags.pasted).toMatchObject({ measured: 20, threshold: 20, state: "in_line" });
    expect(flags.fast_writing).toMatchObject({ measured: 400, threshold: 400, state: "in_line" });
    expect(flags.few_revisions).toMatchObject({ measured: 10, threshold: 10, state: "in_line" });
  });

  it("is for review above the paste and speed thresholds and below the changes threshold", () => {
    const flags = byKind(evaluateReviewFlags(student(20.1, 149, 9), SET, []));
    expect(flags.pasted!.state).toBe("for_review");
    expect(flags.fast_writing).toMatchObject({ measured: 403, state: "for_review" });
    expect(flags.few_revisions!.state).toBe("for_review");
  });

  it("never reads many changes or slow writing as for review", () => {
    const flags = byKind(evaluateReviewFlags(student(0, 2_000, 500), SET, []));
    expect(flags.fast_writing!.state).toBe("in_line");
    expect(flags.few_revisions!.state).toBe("in_line");
  });

  it("says threshold_not_set and still measures when the institution has no threshold", () => {
    const flags = evaluateReviewFlags(student(80, 10, 1), NONE, []);
    expect(flags.map((flag) => [flag.state, flag.measured, flag.threshold])).toEqual([
      ["threshold_not_set", 80, null],
      ["threshold_not_set", 6000, null],
      ["threshold_not_set", 1, null],
    ]);
  });

  it("is off where nothing is measured, threshold or not", () => {
    const flags = evaluateReviewFlags(student(null, null, null), SET, []);
    expect(flags.map((flag) => [flag.state, flag.measured, flag.threshold])).toEqual([
      ["off", null, 20],
      ["off", null, 400],
      ["off", null, 10],
    ]);
  });
});

describe("class comparison", () => {
  const FIVE = [
    student(10, 100, 20),
    student(20, 200, 30),
    student(30, 300, 40),
    student(40, 400, 50),
    student(0, 600, 10),
  ];

  it("publishes the average of each measure from five students", () => {
    const flags = byKind(evaluateReviewFlags(FIVE[0]!, NONE, FIVE));
    expect(flags.pasted!.classComparison).toEqual({
      status: "available",
      average: 20,
      students: 5,
    });
    // 600, 300, 200, 150, 100 inputs per minute.
    expect(flags.fast_writing!.classComparison).toEqual({
      status: "available",
      average: 270,
      students: 5,
    });
    expect(flags.few_revisions!.classComparison).toEqual({
      status: "available",
      average: 30,
      students: 5,
    });
  });

  it("suppresses below five students, counting only those with the measure", () => {
    const four = FIVE.slice(0, 4);
    expect(byKind(evaluateReviewFlags(FIVE[0]!, SET, four)).pasted!.classComparison).toEqual({
      status: "suppressed",
    });
    const oneWithoutRhythm = [...FIVE.slice(0, 4), student(5, null, 5)];
    const flags = byKind(evaluateReviewFlags(FIVE[0]!, SET, oneWithoutRhythm));
    expect(flags.fast_writing!.classComparison).toEqual({ status: "suppressed" });
    expect(flags.pasted!.classComparison).toMatchObject({ status: "available", students: 5 });
  });

  it("rounds the average to one decimal and never leaks a single value", () => {
    expect(classComparisonOf([1, 2, 2, 2, 2, 2])).toEqual({
      status: "available",
      average: 1.8,
      students: 6,
    });
    expect(classComparisonOf([100, null, null, null, null])).toEqual({ status: "suppressed" });
    expect(classComparisonOf([])).toEqual({ status: "suppressed" });
  });
});
