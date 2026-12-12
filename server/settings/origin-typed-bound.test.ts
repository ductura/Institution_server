// ED-NEMOGUC-UNOS-SRV: the bound of the server's check of typed ranges from the
// environment. Refusals come first; every value below is invented.
import { describe, expect, it, vi } from "vitest";

import {
  ORIGIN_TYPED_BOUND_MAX,
  ORIGIN_TYPED_BOUND_MIN,
  ORIGIN_TYPED_RESERVE_MAX,
  ORIGIN_TYPED_RESERVE_MIN,
  originTypedBound,
  originTypedBoundProblems,
  originTypedBoundUnsetLine,
} from "./origin-typed-bound.ts";

type Env = Parameters<typeof originTypedBoundProblems>[0];
const BOUND_PROBLEM = "ORIGIN_TYPED_BOUND is not a whole number from 1 to 100000";
const RESERVE_PROBLEM = "ORIGIN_TYPED_RESERVE is not a whole number from 1 to 1000000";
const MARKER = "invented-secret";
const BAD = [
  "",
  " ",
  "abc",
  "0",
  "-7",
  "07",
  "1e3",
  "0x10",
  "1_000",
  "7.5",
  "Infinity",
  "１２",
  "12\n",
  "\t12",
  "12 ",
  `${MARKER}-12`,
];

describe("originTypedBoundProblems refusals", () => {
  it.each([...BAD, "100001"])("refuses ORIGIN_TYPED_BOUND %j by name only", (value) => {
    const problems = originTypedBoundProblems({
      ORIGIN_TYPED_BOUND: value,
      ORIGIN_TYPED_RESERVE: "40",
    });
    expect(problems).toEqual([BOUND_PROBLEM]);
    expect(problems.join(" ")).not.toContain(MARKER);
  });

  it.each([...BAD, "1000001"])("refuses ORIGIN_TYPED_RESERVE %j by name only", (value) => {
    const problems = originTypedBoundProblems({
      ORIGIN_TYPED_BOUND: "12",
      ORIGIN_TYPED_RESERVE: value,
    });
    expect(problems).toEqual([RESERVE_PROBLEM]);
    expect(problems.join(" ")).not.toContain(MARKER);
  });

  it("refuses one variable set without the other, never defaulting it", () => {
    expect(originTypedBoundProblems({ ORIGIN_TYPED_BOUND: "12" })).toEqual([RESERVE_PROBLEM]);
    expect(originTypedBound({ ORIGIN_TYPED_BOUND: "12" })).toBeNull();
    expect(originTypedBoundProblems({ ORIGIN_TYPED_RESERVE: "40" })).toEqual([BOUND_PROBLEM]);
    expect(originTypedBoundUnsetLine({ ORIGIN_TYPED_RESERVE: "40" })).toBeNull();
  });

  it("refuses a value that is not a string, and never calls a getter", () => {
    expect(
      originTypedBoundProblems({
        ORIGIN_TYPED_BOUND: 12,
        ORIGIN_TYPED_RESERVE: "40",
      } as unknown as Env),
    ).toEqual([BOUND_PROBLEM]);
    const get = vi.fn(() => "12");
    const env = Object.defineProperty({ ORIGIN_TYPED_RESERVE: "40" }, "ORIGIN_TYPED_BOUND", {
      get,
      enumerable: true,
    });
    expect(originTypedBoundProblems(env)).toEqual([BOUND_PROBLEM]);
    expect(originTypedBound(env)).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });
});

describe("originTypedBound", () => {
  it("is null when unset, also when only inherited: the check is off", () => {
    expect(originTypedBoundProblems({})).toEqual([]);
    expect(originTypedBound({})).toBeNull();
    const inherited = Object.create({
      ORIGIN_TYPED_BOUND: "12",
      ORIGIN_TYPED_RESERVE: "40",
    }) as Env;
    expect(originTypedBoundProblems(inherited)).toEqual([]);
    expect(originTypedBound(inherited)).toBeNull();
  });

  it("reads whole numbers within the ranges", () => {
    const pairs = [
      [ORIGIN_TYPED_BOUND_MIN, ORIGIN_TYPED_RESERVE_MIN],
      [12, 40],
      [ORIGIN_TYPED_BOUND_MAX, ORIGIN_TYPED_RESERVE_MAX],
    ] as const;
    for (const [perSecond, reserve] of pairs) {
      const env = { ORIGIN_TYPED_BOUND: String(perSecond), ORIGIN_TYPED_RESERVE: String(reserve) };
      expect(originTypedBoundProblems(env)).toEqual([]);
      expect(originTypedBound(env)).toEqual({ perSecond, reserve });
    }
  });
});

describe("originTypedBoundUnsetLine", () => {
  it("is one line naming the variables when both are unset, and none otherwise", () => {
    const line = originTypedBoundUnsetLine({});
    expect(line).not.toBeNull();
    expect(JSON.parse(line!)).toMatchObject({ event: "origin.typed_bound_unset" });
    expect(line).toContain("ORIGIN_TYPED_BOUND");
    expect(line).toContain("ORIGIN_TYPED_RESERVE");
    const set = { ORIGIN_TYPED_BOUND: "12", ORIGIN_TYPED_RESERVE: "40" };
    expect(originTypedBoundUnsetLine(set)).toBeNull();
  });
});
