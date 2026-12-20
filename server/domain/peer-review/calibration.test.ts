import { describe, expect, it } from "vitest";

import { calibrationCompared, calibrationLevels } from "./index.ts";

const RUBRICS = [{ key: "clarity" }, { key: "sources" }];

describe("calibration levels", () => {
  it("keeps the order of the rubrics and accepts 1 to 5", () => {
    expect(calibrationLevels(RUBRICS, { sources: 5, clarity: 1 })).toEqual([
      { key: "clarity", level: 1 },
      { key: "sources", level: 5 },
    ]);
  });

  it("refuses a level of 0 or 6, a fraction and a missing rubric", () => {
    for (const bad of [0, 6, 2.5, "3", null]) {
      expect(() => calibrationLevels(RUBRICS, { clarity: bad, sources: 3 })).toThrow();
    }
    expect(() => calibrationLevels(RUBRICS, { clarity: 3 })).toThrow();
  });
});

describe("calibration comparison", () => {
  const own = { clarity: 2, sources: 5 };
  const teacher = { clarity: 4, sources: 5 };

  it("returns the levels and the difference in the order of the rubrics", () => {
    expect(calibrationCompared(RUBRICS, own, teacher, { clarity: 2, sources: 0 })).toEqual([
      { key: "clarity", own: 2, teacher: 4, difference: 2 },
      { key: "sources", own: 5, teacher: 5, difference: 0 },
    ]);
  });

  it("refuses a level of 0 on either side, even when the difference fits", () => {
    expect(() =>
      calibrationCompared(RUBRICS, { clarity: 0, sources: 5 }, teacher, { clarity: 4, sources: 0 }),
    ).toThrow();
    expect(() =>
      calibrationCompared(RUBRICS, own, { clarity: 0, sources: 5 }, { clarity: 2, sources: 0 }),
    ).toThrow();
  });

  it("refuses a difference above 4 and one that is not the difference of the levels", () => {
    expect(() => calibrationCompared(RUBRICS, own, teacher, { clarity: 5, sources: 0 })).toThrow();
    expect(() => calibrationCompared(RUBRICS, own, teacher, { clarity: 1, sources: 0 })).toThrow();
  });
});
