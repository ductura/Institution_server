// The autotyper rule (A1-AUTOTIPKAC-ZASTAVICA, C14) over invented gaps only.
import { describe, expect, it } from "vitest";

import { BURST_MIN, evaluateAutotyper, FLAG_MIN_BURSTS, isMachineLikeBurst } from "./index.ts";

/** A fixed pseudo-random sequence, so the "human" bursts are the same on every run. */
function humanGaps(count: number, seed: number): number[] {
  let state = seed;
  const gaps: number[] = [];
  for (let i = 0; i < count; i += 1) {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    gaps.push(60 + (state % 241));
  }
  return gaps;
}
const equal = (count: number, gap: number) => Array.from({ length: count }, () => gap);

describe("one burst", () => {
  it("is machine-like when every gap is the same", () => {
    expect(isMachineLikeBurst(equal(40, 80))).toBe(true);
  });

  it("is machine-like for gaps that only wobble by a millisecond or two", () => {
    expect(isMachineLikeBurst(Array.from({ length: 40 }, (_, i) => 80 + (i % 3)))).toBe(true);
  });

  it("is machine-like when one gap repeats in most of a burst that otherwise varies", () => {
    const gaps = [...equal(25, 100), ...humanGaps(15, 7).map((gap) => gap * 4)];
    expect(isMachineLikeBurst(gaps)).toBe(true);
  });

  it("is machine-like when all gaps are zero", () => {
    expect(isMachineLikeBurst(equal(BURST_MIN, 0))).toBe(true);
  });

  it("is not machine-like for an uneven human rhythm", () => {
    expect(isMachineLikeBurst(humanGaps(40, 1))).toBe(false);
    expect(isMachineLikeBurst(humanGaps(130, 99))).toBe(false);
  });

  it("is not judged below the shortest burst, however even", () => {
    expect(isMachineLikeBurst(equal(BURST_MIN - 1, 80))).toBe(false);
    expect(isMachineLikeBurst([])).toBe(false);
  });

  it("is not judged when a gap is not a finite non-negative number", () => {
    expect(isMachineLikeBurst([...equal(39, 80), -1])).toBe(false);
    expect(isMachineLikeBurst([...equal(39, 80), Number.NaN])).toBe(false);
    expect(isMachineLikeBurst([...equal(39, 80), "80"])).toBe(false);
  });

  it("does not take half of the gaps as more than half", () => {
    const gaps = [...equal(20, 100), ...Array.from({ length: 20 }, (_, i) => 300 + i * 37)];
    expect(isMachineLikeBurst(gaps)).toBe(false);
  });
});

describe("a work", () => {
  it("is for review only from FLAG_MIN_BURSTS machine-like bursts", () => {
    const machine = { gapsMs: equal(40, 80) };
    const human = { gapsMs: humanGaps(40, 3) };
    const below = Array.from({ length: FLAG_MIN_BURSTS - 1 }, () => machine);
    expect(evaluateAutotyper([...below, human])).toEqual({
      forReview: false,
      burstsChecked: FLAG_MIN_BURSTS,
      machineLikeBursts: FLAG_MIN_BURSTS - 1,
    });
    expect(evaluateAutotyper([...below, machine, human])).toEqual({
      forReview: true,
      burstsChecked: FLAG_MIN_BURSTS + 1,
      machineLikeBursts: FLAG_MIN_BURSTS,
    });
  });

  it("gives nothing for no bursts, and does not count short or broken bursts", () => {
    expect(evaluateAutotyper([])).toEqual({
      forReview: false,
      burstsChecked: 0,
      machineLikeBursts: 0,
    });
    const result = evaluateAutotyper([
      { gapsMs: equal(5, 80) },
      { gapsMs: [...equal(39, 80), -5] },
      { gapsMs: equal(5, 80) },
    ]);
    expect(result).toEqual({ forReview: false, burstsChecked: 0, machineLikeBursts: 0 });
  });

  it("gives the same answer for the same bursts (no model, no state)", () => {
    const bursts = [{ gapsMs: equal(40, 80) }, { gapsMs: humanGaps(60, 5) }];
    expect(evaluateAutotyper(bursts)).toEqual(evaluateAutotyper(bursts));
  });
});
