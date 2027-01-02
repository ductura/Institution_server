import { describe, expect, it } from "vitest";

import { latePercent, pointsAfter, sumPoints } from "./index.ts";

describe("sumPoints (OC-9)", () => {
  it("adds the points of the marked levels and names what it leaves out", () => {
    expect(
      sumPoints([
        { id: "tema", level: 2, points: [0, 5, 10] },
        { id: "izvori", level: null, points: [0, 2.5, 5] },
        { id: "jezik", level: 1, points: null },
      ]),
    ).toEqual({ points: 10, max: 15, missing: ["izvori"], unscored: ["jezik"] });
  });

  it("the largest points count as the most, in whatever order the teacher wrote them", () => {
    expect(sumPoints([{ id: "a", level: 2, points: [10, 5, 0] }])).toMatchObject({
      points: 0,
      max: 10,
    });
  });

  it("counts in tenths, so the sum has no binary remainder", () => {
    const three = ["a", "b", "c"].map((id) => ({ id, level: 1, points: [0, 0.1, 0.2] }));
    expect(sumPoints(three)).toMatchObject({ points: 0.3, max: 0.6, missing: [] });
  });

  it("there is no sum when no criterion has points", () => {
    expect(sumPoints([{ id: "a", level: 2, points: null }])).toBeNull();
  });
});

describe("latePercent (OC-45)", () => {
  const DAY = 86_400;
  it.each([
    [1, 10],
    [DAY, 10],
    [DAY + 1, 20],
    [9 * DAY, 90],
    [11 * DAY, 100],
  ])("per day: %i seconds late takes %i percent", (late, percent) => {
    expect(latePercent({ kind: "per_day", percent: 10 }, late)).toBe(percent);
  });

  it.each([
    [1, 24, 0],
    [DAY, 24, 0],
    [DAY + 1, 24, 30],
    [30 * DAY, 24, 30],
    [1, 0, 30],
  ])("threshold: %i seconds late with a threshold of %i h takes %i percent", (late, h, percent) => {
    expect(latePercent({ kind: "threshold", afterHours: h, percent: 30 }, late)).toBe(percent);
  });
});

describe("pointsAfter", () => {
  it.each([
    [10, 0, 10],
    [10, 20, 8],
    [12.5, 10, 11.2],
    [0.3, 50, 0.1],
    [0, 50, 0],
    [7.7, 100, 0],
  ])("%f points less %i percent are %f", (points, percent, after) => {
    expect(pointsAfter(points, percent)).toBe(after);
  });
});
