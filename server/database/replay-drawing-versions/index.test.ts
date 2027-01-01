// R-11: the port of the places of the drawings maps the codes of the database
// and never reads a row of an unexpected shape as a version. All values are
// invented.
import { describe, expect, it, vi } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";

import { readReplayDrawingVersions } from "./index.ts";

const TOKEN = "izmisljeni-token-rada-000000000000000000001";
const ROW = {
  afterSegmentHash: "1".repeat(64),
  drawingId: "00000000-0000-4000-8000-0000000000d1",
  versionId: "00000000-0000-4000-8000-0000000000e1",
  title: "Tlocrt",
  version: 2,
  summary: "Izmjena.",
  mediaType: "application/pdf",
  byteSize: 1024,
  sha256: "0".repeat(64),
};
const { mediaType, byteSize, sha256, ...FACTS } = ROW;
const VERSION = { ...FACTS, preview: { mediaType, byteSize, sha256 } };

function read(query: (...args: unknown[]) => Promise<unknown>) {
  const inner: WithActor = (token, run) =>
    run({
      query: (sql: string, params: unknown[]) => query(token, sql, params),
    } as unknown as ActorTransaction);
  return readReplayDrawingVersions(
    withRefs(inner, { "oznaka-rada-0001": "izmisljeni-rad-0001" }),
    TOKEN,
    "oznaka-rada-0001",
  );
}

describe("the places of the drawings in the record", () => {
  it("asks for the work behind the shown id, in the order of the places", async () => {
    const first = { ...ROW, afterSegmentHash: null, summary: null, version: 1 };
    const query = vi.fn().mockResolvedValue({ rows: [first, ROW] });
    expect(await read(query)).toEqual({
      status: "ok",
      drawingVersions: [{ ...VERSION, afterSegmentHash: null, summary: null, version: 1 }, VERSION],
    });
    expect(query).toHaveBeenCalledExactlyOnceWith(
      TOKEN,
      expect.stringMatching(/app\.read_replay_drawing_versions\(\$1\) ORDER BY place_no$/u),
      ["izmisljeni-rad-0001"],
    );
  });

  it("a work without drawings is an empty list", async () => {
    expect(await read(vi.fn().mockResolvedValue({ rows: [] }))).toEqual({
      status: "ok",
      drawingVersions: [],
    });
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
    ["57014", "unavailable"],
  ])("%s is %s", async (code, status) => {
    const query = vi.fn(async () => {
      throw Object.assign(new Error(code), { code });
    });
    expect(await read(query)).toEqual({ status });
  });

  it.each([
    ["a place that is not a hash", { afterSegmentHash: "seg-1" }],
    ["no place at all", { afterSegmentHash: undefined }],
    ["a drawing that is not a uuid", { drawingId: "nije-uuid" }],
    ["a version id that is not a uuid", { versionId: null }],
    ["a title that is not text", { title: null }],
    ["a version number as text", { version: "2" }],
    ["version zero", { version: 0 }],
    ["a summary that is not text", { summary: 1 }],
    ["no media type", { mediaType: null }],
    ["an empty image", { byteSize: 0 }],
    ["an image hash that is not a hash", { sha256: "Z".repeat(64) }],
  ])("a row with %s makes the whole answer unavailable", async (_name, change) => {
    const query = vi.fn().mockResolvedValue({ rows: [ROW, { ...ROW, ...change }] });
    expect(await read(query)).toEqual({ status: "unavailable" });
  });
});
