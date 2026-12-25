// The restores reader of the replay over a fake withActor: the one statement
// and its parameters, the rows, the refusals and every malformed row. Every
// value is invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

import { createReplayRestoreReader, createSummaryRestoreReader, restoresResult } from "./index.ts";

const TOKEN = "izmisljeni-token-citatelja-0000000000000001";
const DOCUMENT = "izmisljeni-rad-0001";
const HASH = "a".repeat(64);
const OTHER = "b".repeat(64);
// The column as app.read_replay_restores names it (a computed key: database names stay snake_case).
const FROM = "restored_from_revision";
const coded = (code: string) => Object.assign(new Error("izmišljeno"), { code });

function fake(answer: unknown[] | Error) {
  const seen: { token: unknown; sql: string; values: readonly unknown[] }[] = [];
  const withActor = (async (token, fn) =>
    fn({
      async query(sql: string, values: readonly unknown[] = []) {
        seen.push({ token, sql, values });
        if (answer instanceof Error) throw answer;
        return { rows: answer };
      },
    } as unknown as ActorTransaction)) as WithActor;
  return {
    reader: createReplayRestoreReader(withRefs(withActor), TOKEN),
    summary: createSummaryRestoreReader(withRefs(withActor), TOKEN),
    seen,
  };
}

describe("createReplayRestoreReader", () => {
  it("calls app.read_replay_restores once with the document, under the session's token", async () => {
    const { reader, seen } = fake([
      { segment_hash: HASH, revision: "3", [FROM]: "1" },
      {
        segment_hash: OTHER,
        revision: "9007199254740991",
        [FROM]: "9007199254740990",
      },
    ]);
    expect(await reader.readRestores(DOCUMENT)).toStrictEqual({
      status: "found",
      marks: [
        { segmentHash: HASH, revision: 3, restoredFromRevision: 1 },
        {
          segmentHash: OTHER,
          revision: Number.MAX_SAFE_INTEGER,
          restoredFromRevision: Number.MAX_SAFE_INTEGER - 1,
        },
      ],
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.token).toBe(TOKEN);
    expect(seen[0]?.sql).toContain("FROM app.read_replay_restores($1)");
    expect(seen[0]?.values).toStrictEqual([DOCUMENT]);
  });

  it("answers no restore as found and empty, as for a refused or missing record", async () => {
    expect(await fake([]).reader.readRestores(DOCUMENT)).toStrictEqual({
      status: "found",
      marks: [],
    });
  });

  it("answers ZD401 as unauthenticated and rethrows anything else", async () => {
    expect(await fake(coded("ZD401")).reader.readRestores(DOCUMENT)).toStrictEqual({
      status: "unauthenticated",
    });
    await expect(fake(coded("57P01")).reader.readRestores(DOCUMENT)).rejects.toThrow("izmišljeno");
  });
});

describe("createSummaryRestoreReader", () => {
  it("reads the same rows through the function of the process summary, never the replay's", async () => {
    const { summary, seen } = fake([{ segment_hash: HASH, revision: "3", [FROM]: "1" }]);
    expect(await summary.readRestores(DOCUMENT)).toStrictEqual({
      status: "found",
      marks: [{ segmentHash: HASH, revision: 3, restoredFromRevision: 1 }],
    });
    expect(seen.map(({ sql }) => sql)).toStrictEqual([
      expect.stringContaining("FROM app.read_process_summary_restores($1)"),
    ]);
  });
});

describe("restoresResult", () => {
  const good = { segment_hash: HASH, revision: "3", [FROM]: "1" };
  it.each([
    ["a hash that is not lowercase SHA-256", { ...good, segment_hash: "A".repeat(64) }],
    ["a short hash", { ...good, segment_hash: "a".repeat(63) }],
    ["no hash", { ...good, segment_hash: null }],
    ["a revision as a number, not the text the statement casts", { ...good, revision: 3 }],
    ["revision 0", { ...good, revision: "0" }],
    ["a revision past 2^53", { ...good, revision: "9007199254740993" }],
    ["a revision with a sign", { ...good, revision: "+3" }],
    ["no revision restored from", { ...good, [FROM]: null }],
    ["revision 0 restored from", { ...good, [FROM]: "0" }],
    ["a restore of the same revision", { ...good, [FROM]: "3" }],
    ["a restore of a later revision", { ...good, [FROM]: "4" }],
  ])("makes the whole answer unavailable for %s", (_label, row) => {
    expect(restoresResult([good, row])).toStrictEqual({
      status: "unavailable",
      reason: "restores_malformed",
    });
  });

  it("makes the whole answer unavailable for a segment named twice", () => {
    expect(restoresResult([good, { ...good, revision: "5" }])).toStrictEqual({
      status: "unavailable",
      reason: "restores_malformed",
    });
  });
});
