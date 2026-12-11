import { describe, expect, it } from "vitest";

import {
  MAX_HISTORY_DAYS,
  daysBetween,
  dailyWordTarget,
  isCalendarDay,
  nextDay,
  wordsHistory,
  type WordsPoint,
} from "./index.ts";

// Every day, count and revision below is invented.
const input = { scopeWords: 1000, wordsNow: 0, today: "2026-11-01", deadlineDay: "2026-11-10" };

describe("days", () => {
  it("accepts only real calendar days", () => {
    expect(isCalendarDay("2028-02-29")).toBe(true);
    for (const bad of [
      "2026-02-29",
      "2026-1-5",
      "2026-13-01",
      "",
      20261101,
      null,
      "2026-11-01T00:00",
    ]) {
      expect(isCalendarDay(bad)).toBe(false);
    }
  });
  it("counts days across month, year and leap day", () => {
    expect(daysBetween("2026-12-31", "2027-01-01")).toBe(1);
    expect(daysBetween("2028-02-28", "2028-03-01")).toBe(2);
    expect(daysBetween("2026-11-05", "2026-11-01")).toBe(-4);
    expect(daysBetween("2026-02-30", "2026-03-01")).toBeNull();
    expect(nextDay("2026-12-31")).toBe("2027-01-01");
    expect(() => nextDay("nope")).toThrow(RangeError);
  });
});

describe("dailyWordTarget", () => {
  it("spreads the missing words over today and the deadline day, rounded up", () => {
    expect(dailyWordTarget(input)).toEqual({
      status: "planned",
      wordsPerDay: 100,
      remainingWords: 1000,
      daysLeft: 10,
    });
    expect(dailyWordTarget({ ...input, wordsNow: 1 })).toMatchObject({
      wordsPerDay: 100,
      remainingWords: 999,
    });
    expect(dailyWordTarget({ ...input, wordsNow: 100 })).toMatchObject({ wordsPerDay: 90 });
  });
  it("on the deadline day asks for everything still missing", () => {
    expect(dailyWordTarget({ ...input, today: "2026-11-10", wordsNow: 400 })).toEqual({
      status: "planned",
      wordsPerDay: 600,
      remainingWords: 600,
      daysLeft: 1,
    });
  });
  it("says reached at or above the scope", () => {
    expect(dailyWordTarget({ ...input, wordsNow: 1000 })).toEqual({ status: "reached" });
    expect(dailyWordTarget({ ...input, wordsNow: 1500, today: "2027-01-01" })).toEqual({
      status: "reached",
    });
  });
  it("gives no plan after the deadline, only what is missing", () => {
    expect(dailyWordTarget({ ...input, today: "2026-11-11", wordsNow: 250 })).toEqual({
      status: "deadline_passed",
      remainingWords: 750,
    });
  });
  it.each([
    { scopeWords: 0 },
    { scopeWords: -5 },
    { scopeWords: 1.5 },
    { scopeWords: 1_000_001 },
    { scopeWords: Number.NaN },
    { wordsNow: -1 },
    { wordsNow: 0.5 },
    { today: "2026-02-30" },
    { deadlineDay: "11/10/2026" },
  ])("refuses %o", (bad) => {
    expect(dailyWordTarget({ ...input, ...bad })).toEqual({ status: "invalid_input" });
  });
});

describe("wordsHistory", () => {
  const pt = (day: string, revision: number, words: number): WordsPoint => ({
    day,
    revision,
    words,
  });

  it("takes the last revision of a day and carries a quiet day forward", () => {
    const history = wordsHistory(
      [
        pt("2026-11-02", 3, 120),
        pt("2026-11-02", 2, 90),
        pt("2026-11-02", 5, 150),
        pt("2026-11-04", 6, 140),
      ],
      "2026-11-01",
      "2026-11-05",
    );
    expect(history).toEqual({
      status: "ok",
      days: [
        { day: "2026-11-01", words: 0, change: 0 },
        { day: "2026-11-02", words: 150, change: 150 },
        { day: "2026-11-03", words: 150, change: 0 },
        { day: "2026-11-04", words: 140, change: -10 },
        { day: "2026-11-05", words: 140, change: 0 },
      ],
    });
  });
  it("starts from the last version before the window and ignores later ones", () => {
    const history = wordsHistory(
      [
        pt("2026-10-20", 1, 40),
        pt("2026-10-25", 4, 80),
        pt("2026-10-25", 3, 70),
        pt("2026-11-09", 9, 999),
      ],
      "2026-11-01",
      "2026-11-02",
    );
    expect(history).toEqual({
      status: "ok",
      days: [
        { day: "2026-11-01", words: 80, change: 0 },
        { day: "2026-11-02", words: 80, change: 0 },
      ],
    });
  });
  it("does not depend on the order of the points", () => {
    const points = [pt("2026-11-01", 1, 10), pt("2026-11-01", 2, 20), pt("2026-11-02", 3, 30)];
    expect(wordsHistory([...points].reverse(), "2026-11-01", "2026-11-02")).toEqual(
      wordsHistory(points, "2026-11-01", "2026-11-02"),
    );
  });
  it("is one empty day for no versions", () => {
    expect(wordsHistory([], "2026-11-01", "2026-11-01")).toEqual({
      status: "ok",
      days: [{ day: "2026-11-01", words: 0, change: 0 }],
    });
  });
  it("refuses a bad range, a bad point and a window that is too long", () => {
    expect(wordsHistory([], "2026-11-02", "2026-11-01").status).toBe("invalid_input");
    expect(wordsHistory([], "2026-02-30", "2026-03-01").status).toBe("invalid_input");
    expect(wordsHistory([pt("2026-11-01", 1, -1)], "2026-11-01", "2026-11-02").status).toBe(
      "invalid_input",
    );
    expect(wordsHistory([pt("bad", 1, 1)], "2026-11-01", "2026-11-02").status).toBe(
      "invalid_input",
    );
    expect(wordsHistory([], "2025-01-01", "2026-11-01").status).toBe("invalid_input");
    const edge = wordsHistory([], "2026-01-01", "2027-02-04"); // exactly MAX_HISTORY_DAYS days
    expect(edge.status === "ok" && edge.days.length).toBe(MAX_HISTORY_DAYS);
  });
});
