// VR-2b (Ductus#2104): in which session an earlier version was restored. Every
// segment, hash and mark is invented; only the fields the function reads are set.
import { describe, expect, it } from "vitest";

import type { EvidenceSegment } from "../../domain/index.ts";

import { sessionRestores } from "./session-restores.ts";

const FIRST = { from: "2026-11-30T10:00:00.000Z", to: "2026-11-30T10:20:00.000Z" };
const SECOND = { from: "2026-11-30T14:00:00.000Z", to: "2026-11-30T14:10:00.000Z" };

const segment = (start: string, end: string, ...sources: string[]) =>
  ({
    observedStartedAt: `2026-11-30T${start}:00.000Z`,
    observedEndedAt: `2026-11-30T${end}:00.000Z`,
    events: sources.map((source) => ({ source })),
  }) as unknown as EvidenceSegment;

const SEGMENTS = [
  segment("10:00", "10:05", "editor"),
  segment("10:05", "10:20", "editor", "unattributed"),
  segment("14:00", "14:10", "unattributed", "editor"),
];
const HASHES = ["a", "b", "c"];
const read = (...marks: string[]) =>
  sessionRestores(SEGMENTS, HASHES, new Set(marks), [FIRST, SECOND]).map((one) => one.restored);

describe("sessionRestores", () => {
  it("marks only the session of the restored segment, with the summary's order and spans", () => {
    expect(sessionRestores(SEGMENTS, HASHES, new Set(["b"]), [FIRST, SECOND])).toStrictEqual([
      { ...FIRST, restored: true },
      { ...SECOND, restored: false },
    ]);
  });

  it("marks nothing without a mark, though a change has no known source", () => {
    expect(read()).toStrictEqual([false, false]);
  });

  it("does not take typing that brought the text back for a restore, though the revision is marked", () => {
    expect(read("a")).toStrictEqual([false, false]);
    expect(read("c")).toStrictEqual([false, false]);
  });

  it("ignores a mark of a segment outside this record", () => {
    expect(read("d")).toStrictEqual([false, false]);
  });
});
