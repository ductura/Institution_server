// SRV-33B-POTROSACI, ARH-R3: the server's replay of a work of document v2,
// which starts at revision 0 of document v2 and records ductus-edit-steps-v1
// (v4 §9 t. 9), on the code it ships: the chain check, the start of a replay
// (findEvidenceStartBreakV2) and readDocumentAtRevision with the v1-on-v2
// replayer the server binds to document v2 (evidence-deps, worker). That start
// is revision 0, so no break is named before the first segment; a record that
// really starts later still has one. The page served for such a record is
// locked in replay.test.ts ("readReplayPage from revision 0 of document v2").
// Invented texts only.
import { describe, expect, it } from "vitest";

import { buildV2Work, V2_WORK_TEXTS } from "../../test-support/v2-work/index.ts";
import {
  findEvidenceStartBreakV2,
  type JcsJsonValue,
  REVISION_ZERO_JCS,
  REVISION_ZERO_V2_JCS,
  verifyCanonicalEvidencePayloadV2,
  verifyEvidenceChainV2,
} from "../domain/index.ts";
import { createEditStepsV1OnV2Replayer } from "../external/storage/index.ts";

import { readDocumentAtRevision } from "./reconstruction/index.ts";

const replayer = createEditStepsV1OnV2Replayer();
const ZERO_V2 = JSON.parse(REVISION_ZERO_V2_JCS) as JcsJsonValue;
const work = await buildV2Work();

/** The segments as the reconstruction takes them: verified, with their hashes. */
async function verified(payloads: readonly string[]) {
  return Promise.all(
    payloads.map(async (payload) => {
      const result = await verifyCanonicalEvidencePayloadV2(payload);
      if (!result.ok) throw new Error(result.reason);
      return { segmentHash: result.sha256, segment: result.segment };
    }),
  );
}

const readAt = async (
  initialDocument: JcsJsonValue,
  payloads: readonly string[],
  revision: number,
) =>
  readDocumentAtRevision({
    initialDocument,
    segments: await verified(payloads),
    revision,
    replayer,
    checkpoint: null,
  });

describe("the server's replay of a work of document v2", () => {
  it("replays every recorded revision from v2 revision 0, with no break before the first", async () => {
    expect(await verifyEvidenceChainV2(work.segments, work.head)).toStrictEqual({
      ok: true,
      head: work.head,
      discontinuities: [],
    });
    const segments = await verified(work.segments);
    expect(await findEvidenceStartBreakV2(ZERO_V2, segments[0]!.segment, replayer)).toStrictEqual({
      ok: true,
      discontinuity: null,
    });
    // One typed step per revision, each the editor's.
    expect(
      segments.flatMap(({ segment }) =>
        segment.events.map((event) => [event.source, event.steps.length]),
      ),
    ).toStrictEqual([
      ["editor", 1],
      ["editor", 1],
      ["editor", 1],
    ]);
    for (let revision = 0; revision <= work.segments.length; revision++) {
      expect(await readAt(ZERO_V2, work.segments, revision)).toMatchObject({
        ok: true,
        canonicalDocument: work.documents[revision],
        source: "full",
      });
    }
    const last = await readAt(ZERO_V2, work.segments, work.segments.length);
    if (!last.ok) throw new Error(last.reason);
    const state = replayer.load(JSON.parse(last.canonicalDocument) as JcsJsonValue);
    expect(state.doc.textContent).toBe(V2_WORK_TEXTS.join(""));
  });

  it("still names a break at the start of a v2 record whose first event is not event 1", async () => {
    const later = await verified((await buildV2Work({ firstSequence: 4 })).segments);
    expect(await findEvidenceStartBreakV2(ZERO_V2, later[0]!.segment, replayer)).toStrictEqual({
      ok: true,
      discontinuity: {
        index: 0,
        previousSequenceTo: 0,
        sequenceFrom: 4,
        sequence: "gap",
        documentHashBreak: false,
      },
    });
  });

  it("refuses v1 revision 0 as the start of a v2 record", async () => {
    const fromV1 = await readAt(
      JSON.parse(REVISION_ZERO_JCS) as JcsJsonValue,
      work.segments,
      work.segments.length,
    );
    // The v1-on-v2 replayer does not read a v1 document: nothing is replayed.
    expect(fromV1).toStrictEqual({
      ok: false,
      reason: "invalid_document",
      segmentIndex: null,
      fallback: null,
    });
  });

  it("refuses a v2 record whose later segment names another format", async () => {
    const mixed = await buildV2Work({ formats: ["ductus-edit-steps-v1", "ductus-edit-steps-v3"] });
    expect(await readAt(ZERO_V2, mixed.segments, 2)).toStrictEqual({
      ok: false,
      reason: "unsupported_format",
      segmentIndex: 1,
      fallback: null,
    });
    // The revision before it still reads.
    expect(await readAt(ZERO_V2, mixed.segments, 1)).toMatchObject({
      ok: true,
      canonicalDocument: mixed.documents[1],
    });
  });
});
