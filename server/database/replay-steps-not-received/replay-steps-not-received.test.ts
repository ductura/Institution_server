// OPORAVAK-SLANJA: the reader of app.read_replay_steps_not_received. Every id,
// hash and token is invented; no database.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

import { createReplayStepsNotReceivedReader, stepsNotReceivedResult } from "./index.ts";

const TOKEN = "izmisljeni-token-citatelja-0000000000000001";
const DOCUMENT = "izmisljeni-rad-0001";
const HASH = "a".repeat(64);
const OTHER = "b".repeat(64);
const row = (hash: unknown, statedBy: unknown = "client") =>
  Object.fromEntries([
    ["segment_hash", hash],
    ["stated_by", statedBy],
  ]);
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
  return { reader: createReplayStepsNotReceivedReader(withRefs(withActor), TOKEN), seen };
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

describe("stepsNotReceivedResult", () => {
  it("no rows is a record without a statement", () => {
    expect(stepsNotReceivedResult([])).toStrictEqual({ status: "found", marks: [] });
  });

  it.each([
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
