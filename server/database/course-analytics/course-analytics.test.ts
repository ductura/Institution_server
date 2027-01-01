// EF-217: the port of the switches of a course's analytics over a fake
// transaction: the calls it makes, each refusal, and a list the port cannot
// vouch for, which is a fault and never a guess. All values are invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

import { createCourseAnalytics, createWorkAnalyticsShown } from "./index.ts";

const COURSE = "00000000-0000-4000-8000-0000000000c1";
const AT = new Date("2027-01-01T10:00:00.000Z");

function over(answer: Record<string, unknown>[] | Error) {
  const seen: { text: string; values: readonly unknown[] | undefined }[] = [];
  const withActor: WithActor = async (_token, run) =>
    run({
      async query<Row>(text: string, values?: readonly unknown[]) {
        seen.push({ text, values });
        if (answer instanceof Error) throw answer;
        return { rows: answer as Row[], rowCount: answer.length };
      },
    } as ActorTransaction);
  return {
    port: createCourseAnalytics(withActor),
    shown: createWorkAnalyticsShown(withRefs(withActor)),
    seen,
  };
}
const coded = (code: string) => Object.assign(new Error("izmisljena greska"), { code });
const row = (kind: string, more: Record<string, unknown> = {}) => ({
  ...{ kind, enabled: true, shown: true },
  ...Object.fromEntries([
    ["changed_by_name", null],
    ["changed_at", null],
  ]),
  ...more,
});
const OFF = {
  enabled: false,
  shown: false,
  ...Object.fromEntries([
    ["changed_by_name", "Vesna Izmisljena"],
    ["changed_at", AT],
  ]),
};
const ROWS = [
  row("origin_composition", OFF),
  row("review_flags", { shown: false }),
  row("autotyper_flag"),
];

describe("the switches of a course", () => {
  it("are read and switched by one function each, in the fixed order", async () => {
    const { port, seen } = over(ROWS);
    const expected = {
      status: "ok",
      analytics: [
        {
          kind: "origin_composition",
          enabled: false,
          shown: false,
          changedBy: "Vesna Izmisljena",
          changedAt: AT.toISOString(),
        },
        { kind: "review_flags", enabled: true, shown: false, changedBy: null, changedAt: null },
        { kind: "autotyper_flag", enabled: true, shown: true, changedBy: null, changedAt: null },
      ],
    };
    expect(await port.read("t", COURSE)).toEqual(expected);
    expect(await port.setEnabled("t", COURSE, "origin_composition", false)).toEqual(expected);
    expect(seen.map((q) => q.values)).toEqual([[COURSE], [COURSE, "origin_composition", false]]);
    expect(seen[1]!.text).toContain("app.course_analytics_switch($1, $2, $3)");
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
    ["ZD409", "conflict"],
    ["ZD422", "invalid"],
    ["08006", "unavailable"],
  ])("maps %s to %s", async (code, status) => {
    const { port } = over(coded(code));
    expect(await port.read("t", COURSE)).toEqual({ status });
    expect(await port.setEnabled("t", COURSE, "review_flags", true)).toEqual({ status });
    expect(await port.readForStudent("t", COURSE)).toEqual({ status });
  });

  it.each([
    ["a missing kind", ROWS.slice(1)],
    ["another order", [ROWS[1]!, ROWS[0]!, ROWS[2]!]],
    [
      "shown while switched off",
      [row("origin_composition", { ...OFF, shown: true }), ...ROWS.slice(1)],
    ],
    [
      "off with no time",
      [row("origin_composition", { enabled: false, shown: false }), ...ROWS.slice(1)],
    ],
    [
      "a word in place of the switch",
      [row("origin_composition", { enabled: "true" }), ...ROWS.slice(1)],
    ],
  ])("are unavailable with %s", async (_name, rows) => {
    expect(await over(rows).port.read("t", COURSE)).toEqual({ status: "unavailable" });
  });
});

describe("what the student and a route read", () => {
  const four = ["origin_composition", "review_flags", "autotyper_flag", "input_rhythm"];
  it("the student reads all four, and nothing of who switched", async () => {
    const { port } = over(four.map((kind) => ({ kind, shown: kind !== "review_flags" })));
    expect(await port.readForStudent("t", COURSE)).toEqual({
      status: "ok",
      analytics: four.map((kind) => ({ kind, shown: kind !== "review_flags" })),
    });
    expect(
      await over(four.slice(1).map((kind) => ({ kind, shown: true }))).port.readForStudent(
        "t",
        COURSE,
      ),
    ).toEqual({ status: "unavailable" });
  });

  it.each([
    [[{ shown: true }], true],
    [[{ shown: false }], false],
    [[], "unavailable"],
    [coded("ZD403"), "unavailable"],
  ] as const)("a route reads %j as %s", async (answer, expected) => {
    const { shown } = over(answer as Record<string, unknown>[] | Error);
    expect(await shown("t", "izmisljeni-rad-0001", "autotyper_flag")).toBe(expected);
  });
});
