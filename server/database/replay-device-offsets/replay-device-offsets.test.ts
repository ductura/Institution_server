// R-169: the reader of app.read_replay_device_offsets. Every id, hash and
// token is invented; no database.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

import { createReplayDeviceOffsetReader, deviceOffsetsResult } from "./index.ts";

const TOKEN = "izmisljeni-token-citatelja-0000000000000001";
const DOCUMENT = "izmisljeni-rad-0001";
const HASH = "a".repeat(64);
const OTHER = "b".repeat(64);
const row = (hash: unknown, offset: unknown = 120, statedBy: unknown = "client") =>
  Object.fromEntries([
    ["segment_hash", hash],
    ["utc_offset_minutes", offset],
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
  return { reader: createReplayDeviceOffsetReader(withRefs(withActor), TOKEN), seen };
}

describe("createReplayDeviceOffsetReader", () => {
  it("calls the read once with the document, under the session's token", async () => {
    const { reader, seen } = fake([row(HASH), row(OTHER, -210)]);
    expect(await reader.readDeviceOffsets(DOCUMENT)).toStrictEqual({
      status: "found",
      marks: [
        { segmentHash: HASH, utcOffsetMinutes: 120, statedBy: "client" },
        { segmentHash: OTHER, utcOffsetMinutes: -210, statedBy: "client" },
      ],
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ token: TOKEN, values: [DOCUMENT] });
    expect(seen[0]?.sql).toContain("app.read_replay_device_offsets($1)");
  });

  it("ZD401 is unauthenticated; any other error is rethrown", async () => {
    expect(await fake(coded("ZD401")).reader.readDeviceOffsets(DOCUMENT)).toStrictEqual({
      status: "unauthenticated",
    });
    await expect(fake(coded("08006")).reader.readDeviceOffsets(DOCUMENT)).rejects.toThrow(
      "izmišljeno",
    );
  });
});

describe("deviceOffsetsResult", () => {
  it("no rows is a record without an offset", () => {
    expect(deviceOffsetsResult([])).toStrictEqual({ status: "found", marks: [] });
  });

  it.each([
    ["a hash of another form", [row("A".repeat(64))]],
    ["no hash", [row(null)]],
    ["the same segment twice", [row(HASH), row(HASH, 60)]],
    ["an offset stated by anyone but the client", [row(HASH), row(OTHER, 60, "server")]],
    ["no offset", [row(HASH, null)]],
    ["an offset as text", [row(HASH, "120")]],
    ["an offset out of range", [row(HASH, 855)]],
    ["an offset of no whole quarter of an hour", [row(HASH, 61)]],
  ])("%s makes the whole answer unavailable", (_label, rows) => {
    expect(deviceOffsetsResult(rows)).toStrictEqual({
      status: "unavailable",
      reason: "device_offsets_malformed",
    });
  });
});
