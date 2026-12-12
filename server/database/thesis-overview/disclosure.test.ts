import { expect, it } from "vitest";

import {
  deriveBounds,
  determinedByEqualities,
  exposedCells,
  protectSmallCounts,
  type Relation,
} from "./disclosure.ts";

// NF-A-IZVJESCE-DEKANAT-SRV (presuda srv#1454, nalaz 1): a count below five
// must not come back by subtraction.
const eq = (...pairs: [number, number][]): Relation => ({ kind: "eq", terms: new Map(pairs) });
const ge = (...pairs: [number, number][]): Relation => ({ kind: "ge", terms: new Map(pairs) });

it("the equalities fix an unknown only when no other unknown is left with it", () => {
  // c0 + c1 = c2
  const total = [eq([0, 1], [1, 1], [2, -1])];
  expect(determinedByEqualities(total, new Set([0]))).toEqual(new Set([0]));
  expect(determinedByEqualities(total, new Set([0, 1]))).toEqual(new Set());
  // Two sums of the same total: c0 + c1 = c2 and c3 + c4 = c2. Hiding c3
  // alone gives it back from the second sum; with c4 hidden too, nothing is.
  const twice = [...total, eq([3, 1], [4, 1], [2, -1])];
  expect(determinedByEqualities(twice, new Set([0, 1, 3]))).toEqual(new Set([3]));
  expect(determinedByEqualities(twice, new Set([0, 1, 3, 4]))).toEqual(new Set());
  // Hiding the total and one part: the second sum gives the total back, and
  // then the part.
  expect(determinedByEqualities(twice, new Set([0, 2]))).toEqual(new Set([0, 2]));
});

it("a single hidden part of a shown total is hidden together with the next smallest part", () => {
  // 3 + 20 = 23: hiding only the 3 gives it back as 23 - 20.
  const hidden = protectSmallCounts([3, 20, 23], [eq([0, 1], [1, 1], [2, -1])]);
  expect(hidden).toEqual(
    new Map([
      [0, "small"],
      [1, "complement"],
    ]),
  );
  expect(exposedCells([3, 20, 23], hidden, [eq([0, 1], [1, 1], [2, -1])])).toEqual(new Set());
});

it("the bounds of two small counts can pin them, so the total is hidden too", () => {
  // 4 + 4 = 8: both are "<5", each at most 4, so each is exactly 4.
  const relations = [eq([0, 1], [1, 1], [2, -1])];
  const small = new Map([
    [0, "small" as const],
    [1, "small" as const],
  ]);
  expect(deriveBounds([4, 4, 8], small, relations)).toMatchObject({ lo: [4, 4, 8], hi: [4, 4, 8] });
  const hidden = protectSmallCounts([4, 4, 8], relations);
  expect(hidden.get(2)).toBe("complement");
  expect(exposedCells([4, 4, 8], hidden, relations)).toEqual(new Set());
});

it("handed in is the works less those not handed in, so it is covered too", () => {
  // works 9 = handed in 4 ("<5") + not handed in 5: hiding only the 4 gives it
  // back as 9 - 5, so the smaller of the two others is hidden with it.
  const relations = [eq([0, 1], [1, -1], [2, -1]), ge([0, 1], [1, -1])];
  const hidden = protectSmallCounts([9, 4, 5], relations);
  expect(hidden).toEqual(
    new Map([
      [1, "small"],
      [2, "complement"],
    ]),
  );
  expect(exposedCells([9, 4, 5], hidden, relations)).toEqual(new Set());
});

it("a zero that can be worked out names nobody and needs no cover", () => {
  expect(protectSmallCounts([0, 9, 9], [eq([0, 1], [1, 1], [2, -1])])).toEqual(
    new Map([[0, "small"]]),
  );
});
