// The port of the review flags' facts over a fake transaction: the teacher's facts and the
// class's, the owner's and a refused work's 404, and a row the port cannot vouch for.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

import { createReviewFlagsReader, factsOfRow } from "./index.ts";

type Answer = Record<string, unknown>[] | Error;

function fake(answers: (sql: string) => Answer) {
  const seen: string[] = [];
  const withActor: WithActor = async (_token, run) =>
    run({
      async query<Row>(text: string) {
        seen.push(text);
        const answer = answers(text);
        if (answer instanceof Error) throw answer;
        return { rows: answer as Row[], rowCount: answer.length };
      },
    } as ActorTransaction);
  return { read: createReviewFlagsReader(withRefs(withActor)), seen };
}

const coded = (code: string) => Object.assign(new Error(code), { code });
const ACCESS = [{ assignmentId: "00000000-0000-4000-8000-0000000000a1", isOwner: false }];
const OWN = [{ total: "120", pasted: "25.0", changes: "7", gap: 150, threshold: "20" }];
const CLASS = [
  { total: "120", pasted: "25.0", changes: "7", gap: 150 },
  { total: "0", pasted: null, changes: "0", gap: null },
];

function answers(
  overrides: { access?: Answer; own?: Answer; class?: Answer; shown?: Answer } = {},
) {
  return (sql: string): Answer => {
    if (sql.includes("app.origin_work_access")) return overrides.access ?? ACCESS;
    if (sql.includes("app.work_analytics_shown")) return overrides.shown ?? [{ shown: true }];
    if (sql.includes("threshold_status_v2")) return overrides.own ?? OWN;
    if (sql.includes("app.review_flag_class_facts")) return overrides.class ?? CLASS;
    throw new Error(`an unexpected query: ${sql}`);
  };
}

describe("factsOfRow", () => {
  it("has no paste share and no changes while no text is recorded", () => {
    expect(factsOfRow({ total: "0", pasted: "0", changes: "0", gap: null })).toEqual({
      pastedPercent: null,
      medianGapMs: null,
      changes: null,
    });
  });

  it.each([
    ["a share above 100", { total: 1, pasted: 101, changes: 1, gap: 1 }],
    ["a negative gap", { total: 1, pasted: 1, changes: 1, gap: -1 }],
    ["no total", { pasted: 1, changes: 1, gap: 1 }],
    ["a word", { total: "many", pasted: 1, changes: 1, gap: 1 }],
  ])("refuses %s", (_name, row) => {
    expect(() => factsOfRow(row)).toThrow();
  });
});

describe("createReviewFlagsReader", () => {
  it("answers nothing and reads no fact once the teacher switched them off (EF-217)", async () => {
    const { read, seen } = fake(answers({ shown: [{ shown: false }] }));
    await expect(read("t", "izmisljeni-rad-0001")).resolves.toEqual({ status: "not_found" });
    expect(seen.some((sql) => /threshold_status|class_facts/u.test(sql))).toBe(false);
  });

  it.each([
    ["no row", []],
    ["not a boolean", [{ shown: null }]],
  ])("is unavailable when the switch answers %s", async (_name, shown) => {
    const { read } = fake(answers({ shown }));
    await expect(read("t", "izmisljeni-rad-0001")).resolves.toEqual({ status: "unavailable" });
  });

  it("reads the teacher's facts, the threshold and the class in one transaction", async () => {
    const { read, seen } = fake(answers());
    await expect(read("t", "izmisljeni-rad-0001")).resolves.toEqual({
      status: "ok",
      own: { pastedPercent: 25, medianGapMs: 150, changes: 7 },
      pastedThresholdPercent: 20,
      classmates: [
        { pastedPercent: 25, medianGapMs: 150, changes: 7 },
        { pastedPercent: null, medianGapMs: null, changes: null },
      ],
    });
    expect(seen.some((sql) => sql.includes("app.review_flag_class_facts"))).toBe(true);
  });

  it("is not_found for the student who owns the work, before reading any fact", async () => {
    const { read, seen } = fake(answers({ access: [{ ...ACCESS[0], isOwner: true }] }));
    await expect(read("t", "izmisljeni-rad-0001")).resolves.toEqual({ status: "not_found" });
    expect(seen).toHaveLength(1);
  });

  it.each([
    ["ZD403", "not_found"],
    ["ZD404", "not_found"],
    ["ZD401", "unauthenticated"],
    ["XX000", "unavailable"],
  ])("maps %s to %s", async (code, status) => {
    const { read } = fake(answers({ access: coded(code) }));
    await expect(read("t", "izmisljeni-rad-0001")).resolves.toEqual({ status });
  });

  it("is unavailable for a class it cannot vouch for", async () => {
    const bad = [
      {},
      { total: 1, pasted: 200, changes: 1, gap: 1 },
      { total: 1, pasted: 1, changes: null, gap: 1 },
      { total: "", pasted: 1, changes: 1, gap: 1 },
    ];
    for (const row of bad) {
      const { read } = fake(answers({ class: [CLASS[0]!, row] }));
      await expect(read("t", "izmisljeni-rad-0001")).resolves.toEqual({ status: "unavailable" });
    }
  });

  it("is unavailable without exactly one row of own facts", async () => {
    const { read } = fake(answers({ own: [] }));
    await expect(read("t", "izmisljeni-rad-0001")).resolves.toEqual({ status: "unavailable" });
  });
});
