// OPORAVAK-SLANJA: the reader of app.read_replay_steps_not_received. Every id,
// hash and token is invented; no database.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

import {
  createReplayStepsNotReceivedReader,
  createSummaryStepsNotReceivedReader,
  stepsNotReceivedResult,
  type SummarySurface,
} from "./index.ts";

const TOKEN = "izmisljeni-token-citatelja-0000000000000001";
const DOCUMENT = "izmisljeni-rad-0001";
const HASH = "a".repeat(64);
const OTHER = "b".repeat(64);
const row = (hash: unknown, statedBy: unknown = "client", cause: unknown = null) =>
  Object.fromEntries([
    ["segment_hash", hash],
    ["stated_by", statedBy],
    ["interruption_cause", cause],
  ]);
const withoutCause = Object.fromEntries(
  Object.entries(row(HASH)).filter(([column]) => column !== "interruption_cause"),
);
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
  const bound = withRefs(withActor);
  return {
    reader: createReplayStepsNotReceivedReader(bound, TOKEN),
    summary: (surface: SummarySurface) =>
      createSummaryStepsNotReceivedReader(bound, TOKEN, surface),
    seen,
  };
}

describe("createReplayStepsNotReceivedReader", () => {
  it("calls the read once with the document, under the session's token", async () => {
    const { reader, seen } = fake([row(HASH), row(OTHER)]);
    expect(await reader.readStepsNotReceived(DOCUMENT)).toStrictEqual({
      status: "found",
      marks: [
        { segmentHash: HASH, statedBy: "client" },
        { segmentHash: OTHER, statedBy: "client" },
      ],
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ token: TOKEN, values: [DOCUMENT] });
    expect(seen[0]?.sql).toContain("app.read_replay_steps_not_received($1)");
  });

  it("ZD401 is unauthenticated; any other error is rethrown", async () => {
    expect(await fake(coded("ZD401")).reader.readStepsNotReceived(DOCUMENT)).toStrictEqual({
      status: "unauthenticated",
    });
    await expect(fake(coded("08006")).reader.readStepsNotReceived(DOCUMENT)).rejects.toThrow(
      "izmišljeno",
    );
  });
});

describe("createSummaryStepsNotReceivedReader", () => {
  it.each(["process_summary", "fast_path"] as const)(
    "reads the same rows through the function of the summary, as %s, never the replay's",
    async (surface) => {
      const { summary, seen } = fake([row(HASH)]);
      expect(await summary(surface).readStepsNotReceived(DOCUMENT)).toStrictEqual({
        status: "found",
        marks: [{ segmentHash: HASH, statedBy: "client" }],
      });
      expect(seen).toStrictEqual([
        {
          token: TOKEN,
          sql: expect.stringContaining("app.read_process_summary_steps_not_received($1, $2)"),
          values: [DOCUMENT, surface],
        },
      ]);
    },
  );

  it("answers a malformed row and a closed session as the reader of the replay", async () => {
    const read = (answer: unknown[] | Error) =>
      fake(answer).summary("process_summary").readStepsNotReceived(DOCUMENT);
    expect(await read([row(HASH, "server")])).toMatchObject({ status: "unavailable" });
    expect(await read(coded("ZD401"))).toStrictEqual({ status: "unauthenticated" });
    await expect(read(coded("08006"))).rejects.toThrow("izmišljeno");
  });
});

describe("stepsNotReceivedResult", () => {
  it("no rows is a record without a statement", () => {
    expect(stepsNotReceivedResult([])).toStrictEqual({ status: "found", marks: [] });
  });

  it("the cause the client stated is with its segment, and no key where it stated none (R-143)", () => {
    const rows = [row(HASH, "client", "offline"), row(OTHER, "client", "unclean_close")];
    expect(stepsNotReceivedResult([...rows, row("c".repeat(64))])).toStrictEqual({
      status: "found",
      marks: [
        {
          segmentHash: HASH,
          statedBy: "client",
          interruption: { cause: "offline", statedBy: "client" },
        },
        {
          segmentHash: OTHER,
          statedBy: "client",
          interruption: { cause: "unclean_close", statedBy: "client" },
        },
        { segmentHash: "c".repeat(64), statedBy: "client" },
      ],
    });
  });

  it.each([
    ["a cause this server does not know", [row(HASH, "client", "crash")]],
    ["a row without the column of the cause", [withoutCause]],
    ["a hash of another form", [row("A".repeat(64))]],
    ["no hash", [row(null)]],
    ["the same segment twice", [row(HASH), row(HASH)]],
    ["a statement of anyone but the client", [row(HASH), row(OTHER, "server")]],
    ["no word of who stated it", [row(HASH, null)]],
  ])("%s makes the whole answer unavailable", (_label, rows) => {
    expect(stepsNotReceivedResult(rows)).toStrictEqual({
      status: "unavailable",
      reason: "steps_not_received_malformed",
    });
  });
});
