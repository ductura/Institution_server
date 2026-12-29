import { describe, expect, it } from "vitest";

import { assessPartBudget, partHoldReason } from "./part-budget.ts";
import { NIGHTLY_OVERDUE_MS, type NightlyPartAlarm, type NightlyPartSummary } from "./part-pass.ts";

const summary: NightlyPartSummary = {
  day: "2026-03-10",
  checked: 5,
  checkedSegments: 22,
  repeatedSegments: 9,
  broken: 1,
  gone: 1,
  unverified: 0,
  pendingSegments: 0,
  waitingParts: 0,
  oldestWaitingMs: null,
};
// Only examples. The scheduler has no configured objective.
const example = { required: 4, outOf: 5 };

describe("R-166 nightly part budget", () => {
  it.each([
    [0, 0, false],
    [1, 1, false],
    [2, 2, true],
    [5, 5, true],
  ] as const)(
    "%i failed part checks burn %i times the allowance",
    (broken, burnRate, overBudget) => {
      expect(assessPartBudget({ ...summary, broken }, example).measurement).toEqual({
        checkedParts: 5,
        failedChecks: broken,
        failedFraction: broken / 5,
        budgetFraction: 1 / 5,
        burnRate,
        overBudget,
      });
    },
  );

  it("keeps unavailable work, repeated segments and backlog out of the denominator", () => {
    const report = assessPartBudget(
      {
        ...summary,
        unverified: 3,
        pendingSegments: 49,
        waitingParts: 12,
        oldestWaitingMs: NIGHTLY_OVERDUE_MS,
      },
      example,
    );
    expect(report.coverage).toEqual({
      unverifiedWorks: 3,
      pendingSegments: 49,
      waitingPartsAtLeast: 12,
      overdue: false,
    });
    expect(report.measurement).toEqual(assessPartBudget(summary, example).measurement);
  });

  it("does not claim success or a breach from no checked parts", () => {
    const empty = { ...summary, checked: 0, broken: 0, checkedSegments: 0, repeatedSegments: 0 };
    expect(assessPartBudget(empty, example).measurement).toBeNull();
    expect(
      assessPartBudget(
        { ...empty, unverified: 1, oldestWaitingMs: NIGHTLY_OVERDUE_MS + 1 },
        example,
      ),
    ).toMatchObject({ measurement: null, coverage: { overdue: true, unverifiedWorks: 1 } });
  });

  it.each([0, 1])("never divides by zero for a zero-error objective with %i failures", (broken) => {
    expect(
      assessPartBudget({ ...summary, broken }, { required: 1, outOf: 1 }).measurement,
    ).toMatchObject({ budgetFraction: 0, burnRate: null, overBudget: broken > 0 });
  });

  it("distinguishes a one-unit overrun even when the ratio rounds to one", () => {
    const n = Number.MAX_SAFE_INTEGER;
    expect(
      assessPartBudget({ ...summary, checked: n - 1, broken: n - 2 }, { required: 1, outOf: n - 2 })
        .measurement?.overBudget,
    ).toBe(true);
  });

  it.each([
    [0, 0],
    [1, 0],
    [6, 5],
    [-1, 4],
    [1.5, 4],
    [1, Infinity],
  ])("refuses an invalid objective %s/%s", (required, outOf) => {
    expect(() => assessPartBudget(summary, { required, outOf })).toThrow(RangeError);
  });

  it.each([
    { broken: 6 },
    { checked: -1 },
    { unverified: NaN },
    { waitingParts: 1 },
    { oldestWaitingMs: -1 },
  ])("never produces a rate from inconsistent counts %o", (patch) => {
    expect(() => assessPartBudget({ ...summary, ...patch }, example)).toThrow(RangeError);
  });

  it.each([
    ["unreadable", "unverified"],
    ["overdue", "overdue"],
    ["check_threw", "check_failed"],
  ] as const)("limits a %s hold to the affected work", (problem, expected) => {
    const alarm: NightlyPartAlarm = {
      day: summary.day,
      evidencePackageId: "work-a",
      problem,
      at: null,
    };
    expect(partHoldReason("work-a", alarm)).toBe(expected);
    expect(partHoldReason("work-b", alarm)).toBeNull();
  });
});
