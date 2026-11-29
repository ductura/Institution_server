// SRV-33B-POTROSACI: the replay timeline and player of a work of document v2,
// which starts at revision 0 of document v2 and records ductus-edit-steps-v1
// (v4 §9 t. 9). That start is revision 0, so no "starts later" gap is shown;
// a record that really starts later still shows one. Invented texts only.
import { describe, expect, it } from "vitest";

import {
  buildV2Work,
  createReplayStepsV1OnV2,
  V2_WORK_TEXTS,
} from "../../../test-support/v2-work/index.ts";
import { REVISION_ZERO_JCS, REVISION_ZERO_V2_JCS } from "../document/index.ts";

import { buildReplayPlayer } from "./replay-player.ts";
import { buildReplayTimeline } from "./replay-timeline.ts";

const replayer = createReplayStepsV1OnV2();
const work = await buildV2Work();
const record = {
  startDocument: REVISION_ZERO_V2_JCS,
  segments: work.segments,
  head: work.head,
  resumeDocuments: {},
};
const BLOCK = "00000000-0000-4000-8000-000000000000";

describe("the replay of a work of document v2", () => {
  it("shows every recorded step from v2 revision 0, with no gap before the first", async () => {
    const timeline = await buildReplayTimeline(
      { ...record, sessionBreakAboveMinutes: 30 },
      replayer,
    );
    if (!timeline.ok) throw new Error(timeline.reason);
    expect(timeline.markers).toStrictEqual([]);
    expect(timeline.end).toBe("complete");
    expect(timeline.changes.map((change) => change.kind)).toStrictEqual([
      "insert",
      "insert",
      "insert",
    ]);
    expect(timeline.blockHistory(BLOCK).at(-1)).toMatchObject({
      after: V2_WORK_TEXTS.join(""),
      inserted: V2_WORK_TEXTS.at(-1),
    });
  });

  it("plays it without a starts-later gap", async () => {
    const player = await buildReplayPlayer(record, replayer);
    if (!player.ok) throw new Error(player.reason);
    expect(player.total).toBe(3);
    expect(player.entries.every((entry) => entry.entry === "change")).toBe(true);
  });

  it("still shows a starts-later gap for a v2 record whose first event is not event 1", async () => {
    const later = await buildV2Work({ firstSequence: 4 });
    const player = await buildReplayPlayer(
      { ...record, segments: later.segments, head: later.head },
      replayer,
    );
    if (!player.ok) throw new Error(player.reason);
    expect(player.entries[0]).toStrictEqual({ entry: "gap", gap: "starts_later", beforeIndex: 1 });
  });

  it("refuses v1 revision 0 as the start of a v2 record", async () => {
    const timeline = await buildReplayTimeline(
      { ...record, startDocument: REVISION_ZERO_JCS, sessionBreakAboveMinutes: 30 },
      replayer,
    );
    expect(timeline).toStrictEqual({ ok: false, reason: "document_mismatch" });
  });

  it("refuses a v2 record whose later segment names another format", async () => {
    const mixed = await buildV2Work({ formats: ["ductus-edit-steps-v1", "ductus-edit-steps-v3"] });
    const timeline = await buildReplayTimeline(
      {
        startDocument: REVISION_ZERO_V2_JCS,
        segments: mixed.segments,
        head: mixed.head,
        resumeDocuments: {},
        sessionBreakAboveMinutes: 30,
      },
      replayer,
    );
    expect(timeline).toStrictEqual({ ok: false, reason: "unsupported_format" });
  });
});
