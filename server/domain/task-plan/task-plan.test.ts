import { describe, expect, it } from "vitest";

import { MAX_SUGGESTED_STEPS, suggestPlanBackwards } from "./index.ts";

const plan = (wordGoal: number, today: string, deadlineDay: string) =>
  suggestPlanBackwards({ wordGoal, today, deadlineDay });

describe("suggestPlanBackwards", () => {
  it("spreads a goal over the days, the last step on the deadline day at the goal", () => {
    expect(plan(3000, "2026-12-28", "2027-01-03")).toEqual({
      status: "planned",
      steps: [
        { day: "2026-12-28", words: 429 },
        { day: "2026-12-29", words: 858 },
        { day: "2026-12-30", words: 1286 },
        { day: "2026-12-31", words: 1715 },
        { day: "2027-01-01", words: 2143 },
        { day: "2027-01-02", words: 2572 },
        { day: "2027-01-03", words: 3000 },
      ],
    });
  });

  it("is one step on the deadline day when the deadline is today", () => {
    expect(plan(500, "2026-12-28", "2026-12-28")).toEqual({
      status: "planned",
      steps: [{ day: "2026-12-28", words: 500 }],
    });
  });

  it("makes at most ten steps and counts back from the deadline", () => {
    const out = plan(10_000, "2026-12-01", "2027-01-30");
    expect(out.status).toBe("planned");
    if (out.status !== "planned") return;
    expect(out.steps).toHaveLength(MAX_SUGGESTED_STEPS);
    expect(out.steps.at(-1)).toEqual({ day: "2027-01-30", words: 10_000 });
    expect(out.steps[0]?.day).toBe("2026-12-01");
    const days = out.steps.map((step) => step.day);
    expect([...days].sort()).toEqual(days);
    expect(new Set(days).size).toBe(days.length);
  });

  it("makes fewer steps than days for a goal of fewer words", () => {
    expect(plan(2, "2026-12-01", "2026-12-20")).toEqual({
      status: "planned",
      steps: [
        { day: "2026-12-01", words: 1 },
        { day: "2026-12-20", words: 2 },
      ],
    });
  });

  it("has no steps after the deadline", () => {
    expect(plan(500, "2026-12-28", "2026-12-27")).toEqual({ status: "deadline_passed" });
  });

  it.each([
    [0, "2026-12-28", "2026-12-30"],
    [1_000_001, "2026-12-28", "2026-12-30"],
    [1.5, "2026-12-28", "2026-12-30"],
    [100, "2026-02-30", "2026-12-30"],
    [100, "2026-12-28", "28.12.2026"],
  ])("refuses %s words from %s to %s", (words, today, deadline) => {
    expect(plan(words, today, deadline)).toEqual({ status: "invalid_input" });
  });

  it("raises the words with every step and ends at the goal, for any span", () => {
    for (let span = 0; span < 40; span += 1) {
      const deadline = new Date(Date.UTC(2026, 11, 1 + span)).toISOString().slice(0, 10);
      for (const goal of [1, 3, 10, 999, 123_457]) {
        const out = plan(goal, "2026-12-01", deadline);
        if (out.status !== "planned") throw new Error("expected planned");
        const words = out.steps.map((step) => step.words);
        expect(words.at(-1)).toBe(goal);
        expect(words.every((w, i) => i === 0 || w > (words[i - 1] ?? 0))).toBe(true);
        expect(out.steps.at(-1)?.day).toBe(deadline);
      }
    }
  });
});
