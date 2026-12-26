// SRV-1111: the port of the faculty thresholds over a fake withActor. Refusals
// are outcomes, a row of an unexpected shape is unavailable, and the comparison
// answers the three words with the share measured and the threshold each word
// follows from (NF-NAS-6-SRV). All values are invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

import { createFacultyThresholds } from "./index.ts";

const TOKEN = "izmisljeni-token-administratora-00000000001";

function port(answer: unknown) {
  const seen: { text: string; values: readonly unknown[] | undefined }[] = [];
  const withActor = (async (_token, fn) => {
    const tx: ActorTransaction = {
      async query(text, values) {
        seen.push({ text, values });
        if (answer instanceof Error) throw answer;
        return { rows: answer as never[], rowCount: 0 };
      },
    };
    return fn(tx);
  }) as WithActor;
  return { port: createFacultyThresholds(withRefs(withActor)), seen };
}
const sqlError = (code: string) => Object.assign(new Error("izmisljena greska"), { code });
// The database answers snake_case keys; built from pairs (naming-convention).
// An undefined share or threshold leaves the key out. Each row names the rules it
// follows (R-155); without a word about them, those in force now.
const NOW: readonly (readonly [string, unknown])[] = [
  ["basis", "current"],
  ["submitted_at", null],
  ["in_force_since", null],
  ["differs", false],
];
const CLICK = "2026-12-20T10:00:00.000Z";
const SET = "2026-12-01T08:00:00.000Z";
const ofSubmission = (over: Record<string, unknown> = {}) =>
  Object.entries({
    basis: "submission",
    ["submitted_at"]: new Date(CLICK),
    ["in_force_since"]: new Date(SET),
    differs: true,
    ...over,
  });
const row = (
  kind: string | null,
  status: string | null,
  measured?: string | null,
  threshold?: string | null,
  rules: readonly (readonly [string, unknown])[] = NOW,
) =>
  Object.fromEntries(
    [
      ...rules,
      ["kind", kind],
      ["status", status],
      ["measured_percent", measured],
      ["threshold_percent", threshold],
    ].filter(([, value]) => value !== undefined) as [string, unknown][],
  );

describe("faculty thresholds port", () => {
  it("reads the thresholds in order, with numeric strings turned into numbers", async () => {
    const { port: thresholds } = port([
      { kind: "assistant_inserted", thresholdPercent: "10.0", strictness: "hard" },
      { kind: "pasted_unknown", thresholdPercent: "15.0", strictness: "soft" },
    ]);
    expect(await thresholds.read(TOKEN)).toEqual({
      status: "ok",
      thresholds: [
        { origin: "assistant_inserted", thresholdPercent: 10, strictness: "hard" },
        { origin: "pasted_unknown", thresholdPercent: 15, strictness: "soft" },
      ],
    });
  });

  it("reads an empty list while nothing is written (no defaults)", async () => {
    expect(await port([]).port.read(TOKEN)).toEqual({ status: "ok", thresholds: [] });
  });

  it("sets the threshold of one kind and says whether it changed", async () => {
    const { port: thresholds, seen } = port([{ changed: true }]);
    const result = await thresholds.put(TOKEN, {
      origin: "pasted_unknown",
      thresholdPercent: 15.5,
      strictness: "hard",
    });
    expect(result).toEqual({ status: "ok", changed: true });
    expect(seen[0]!.values).toEqual(["pasted_unknown", 15.5, "hard"]);
  });

  it("clears the threshold of one kind", async () => {
    const { port: thresholds, seen } = port([{ changed: false }]);
    expect(await thresholds.clear(TOKEN, "typed")).toEqual({ status: "ok", changed: false });
    expect(seen[0]!.values).toEqual(["typed"]);
  });

  it("compares a work: the word with the share measured (X) and the threshold (Y)", async () => {
    const { port: thresholds, seen } = port([
      row("assistant_inserted", "exceeded", "12.5", "10.0"),
      row("imported_file", "in_line", "10.0", "10"),
      row("pasted_unknown", "for_review", "15.1", "15.0"),
    ]);
    expect(await thresholds.compare(TOKEN, "izmisljeni-rad-0001")).toEqual({
      status: "ok",
      rules: { basis: "current" },
      comparison: [
        {
          origin: "assistant_inserted",
          state: "exceeded",
          measuredPercent: 12.5,
          thresholdPercent: 10,
        },
        { origin: "imported_file", state: "in_line", measuredPercent: 10, thresholdPercent: 10 },
        {
          origin: "pasted_unknown",
          state: "for_review",
          measuredPercent: 15.1,
          thresholdPercent: 15,
        },
      ],
    });
    expect(seen[0]!.text).toContain("measured_percent, threshold_percent");
    expect(seen[0]!.values).toEqual(["izmisljeni-rad-0001"]);
  });

  // R-155: a submitted work keeps the rules of its submission.
  const nothing = (rules: readonly (readonly [string, unknown])[]) =>
    row(null, null, null, null, rules);
  const unknown = Object.entries({
    basis: "unknown",
    ["submitted_at"]: new Date(CLICK),
    ["in_force_since"]: null,
    differs: null,
  });
  it.each([
    [
      "the rules of the submission",
      [row("typed", "in_line", "1.0", "5.0", ofSubmission())],
      { basis: "submission", submittedAt: CLICK, inForceSince: SET, changedSince: true },
      1,
    ],
    [
      "a submission before any threshold",
      [nothing(ofSubmission({ ["in_force_since"]: null, differs: false }))],
      { basis: "submission", submittedAt: CLICK, inForceSince: null, changedSince: false },
      0,
    ],
    ["rules that are not known", [nothing(unknown)], { basis: "unknown", submittedAt: CLICK }, 0],
    ["no threshold now", [nothing(NOW)], { basis: "current" }, 0],
  ])("says which rules the comparison follows: %s", async (_name, rows, rules, count) => {
    for (const read of ["compare", "compareSecond"] as const) {
      const answer = await port(rows).port[read](TOKEN, "izmisljeni-rad-0001");
      expect(answer).toMatchObject({ status: "ok", rules });
      expect(answer).toHaveProperty("comparison.length", count);
    }
  });

  it.each([
    ["no row", []],
    ["a word outside the three", [nothing(ofSubmission({ basis: "guessed" }))]],
    ["no time of the submission", [nothing(ofSubmission({ ["submitted_at"]: null }))]],
    ["a time that is not one", [nothing(ofSubmission({ ["in_force_since"]: "jučer" }))]],
    ["no answer on a change since", [nothing(ofSubmission({ differs: null }))]],
    [
      "a submission under the rules of now",
      [
        nothing([
          ["basis", "current"],
          ["submitted_at", new Date(CLICK)],
        ]),
      ],
    ],
    ["a comparison under unknown rules", [row("typed", "in_line", "1.0", "5.0", unknown)]],
    [
      "two sets of rules",
      [
        row("typed", "in_line", "1.0", "5.0", ofSubmission()),
        row("pasted_unknown", "in_line", "1.0", "5.0", NOW),
      ],
    ],
    ["a second row without a kind", [row("typed", "in_line", "1.0", "5.0"), nothing(NOW)]],
  ])("answers unavailable for the rules with %s", async (_name, rows) => {
    expect(await port(rows).port.compare(TOKEN, "izmisljeni-rad-0001")).toEqual({
      status: "unavailable",
    });
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "forbidden"],
    ["ZD422", "invalid"],
    ["XX000", "unavailable"],
  ])("maps %s to %s", async (code, status) => {
    const { port: thresholds } = port(sqlError(code));
    expect(await thresholds.read(TOKEN)).toEqual({ status });
    expect(
      await thresholds.put(TOKEN, { origin: "typed", thresholdPercent: 1, strictness: "soft" }),
    ).toEqual({ status });
    expect(await thresholds.clear(TOKEN, "typed")).toEqual({ status });
    expect(await thresholds.compare(TOKEN, "izmisljeni-rad-0001")).toEqual({ status });
  });

  const fine = (kind: string, status: string) => row(kind, status, "1.0", "5.0");
  it.each([
    ["a kind out of order", [fine("pasted_unknown", "in_line"), fine("typed", "in_line")]],
    ["a repeated kind", [fine("typed", "in_line"), fine("typed", "in_line")]],
    ["a word outside the three", [fine("typed", "suspect")]],
    ["an unknown kind", [fine("dictated", "in_line")]],
    ["no share measured", [row("typed", "in_line", undefined, "5.0")]],
    ["no threshold", [row("typed", "in_line", "1.0")]],
    ["a share above 100", [row("typed", "exceeded", "100.1", "5")]],
    ["a share that is not a number", [row("typed", "in_line", "x", "5")]],
    ["in_line above the threshold", [row("typed", "in_line", "5.1", "5")]],
    ["exceeded at the threshold", [row("typed", "exceeded", "5.0", "5")]],
  ])("answers unavailable for the comparison with %s", async (_name, rows) => {
    expect(await port(rows).port.compare(TOKEN, "izmisljeni-rad-0001")).toEqual({
      status: "unavailable",
    });
  });

  it.each([
    ["a threshold above 100", [{ kind: "typed", thresholdPercent: 101, strictness: "soft" }]],
    ["a strictness outside the list", [{ kind: "typed", thresholdPercent: 5, strictness: "firm" }]],
    [
      "a threshold that is not a number",
      [{ kind: "typed", thresholdPercent: "x", strictness: "soft" }],
    ],
  ])("answers unavailable for the thresholds with %s", async (_name, rows) => {
    expect(await port(rows).port.read(TOKEN)).toEqual({ status: "unavailable" });
  });

  it.each([[[]], [[{ changed: 7 }]], [[{ changed: "true" }]]])(
    "answers unavailable for a write answer of an unexpected shape",
    async (rows) => {
      expect(await port(rows).port.clear(TOKEN, "typed")).toEqual({ status: "unavailable" });
    },
  );
});
