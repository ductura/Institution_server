// SRV-VRACANJE-VERZIJE-DNEVNIK (Daniel 13. 12. 2026, Studio II, prototype
// point 3): a restore of an earlier version is never shown as typing or a
// paste. The editor writes a restore as one change of the whole sheet with the
// source `unattributed` (WEB restore-editor.ts, appChange, ORIG-VRSTA-WEB); the
// server says which version it restored through the replay's `restores`
// (replay.test.ts). This file locks what the server's projections make of
// such a change, on a real record of document v2 whose hashes are the real
// ones: one change, no typing steps, no paste, the text of the earlier
// revision. ARH-R3: the replay is the server's own (verifyEvidenceChainV2 and
// readDocumentAtRevision with the v1-on-v2 replayer), not a copy of the
// browser's player. Every id and text is invented.
import { describe, expect, it } from "vitest";

import { buildV2Work } from "../../test-support/v2-work/index.ts";
import {
  canonicalEvidenceSegmentV2,
  EDIT_STEP_FORMAT_V1,
  EVIDENCE_CANONICALIZATION_V2,
  EVIDENCE_HASH_ALGORITHM_V2,
  EVIDENCE_SEGMENT_SCHEMA_V2,
  pasteAndDeletionCounts,
  projectProcessSummary,
  REVISION_ZERO_V2_JCS,
  canonicalizeJcs,
  type JcsJsonValue,
  sha256WebCrypto,
  verifyCanonicalEvidencePayloadV2,
  verifyEvidenceChainV2,
} from "../domain/index.ts";
import { createEditStepsV1OnV2Replayer } from "../external/storage/index.ts";

import { readDocumentAtRevision } from "./reconstruction/index.ts";
import { restoreShaped } from "./replay.ts";

const TEXTS = ["Prva izmisljena recenica. ", "Druga izmisljena recenica, ", "i treca."];
const THRESHOLDS = { sessionBreakAboveMinutes: 30, pasteListedAboveCharacters: 0 };

/**
 * Three typed revisions, then a fourth segment that restores revision 1: the
 * one event of the editor's restore, a replacement of the paragraph's whole
 * text with the text of revision 1, source `unattributed`.
 */
async function recordWithRestore() {
  const work = await buildV2Work({ texts: TEXTS });
  const typed = TEXTS.join("");
  const restoredText = TEXTS[0] as string;
  const before = await sha256WebCrypto(work.documents.at(-1)!);
  const after = await sha256WebCrypto(work.documents[1]!);
  const sequence = TEXTS.length + 1;
  const to = 1 + [...typed].length;
  // The removed range carries the hash of its canonical slice, as capture writes it.
  const current = createEditStepsV1OnV2Replayer().load(
    JSON.parse(work.documents.at(-1)!) as JcsJsonValue,
  );
  const removedSha256 = await sha256WebCrypto(
    canonicalizeJcs(current.doc.slice(1, to).toJSON() as JcsJsonValue),
  );
  const restore = canonicalEvidenceSegmentV2({
    evidenceSchema: EVIDENCE_SEGMENT_SCHEMA_V2,
    canonicalization: EVIDENCE_CANONICALIZATION_V2,
    hashAlgorithm: EVIDENCE_HASH_ALGORITHM_V2,
    documentId: "dokument-izmisljeni-v2",
    sessionId: "sesija-izmisljena-v2",
    segmentId: `odsjecak-izmisljeni-v2-${sequence}`,
    sequenceFrom: sequence,
    sequenceTo: sequence,
    observedStartedAt: "2026-11-20T10:00:00.000Z",
    observedEndedAt: "2026-11-20T10:00:00.000Z",
    initialDocumentHash: before,
    finalDocumentHash: after,
    predecessorSegmentHash: work.hashes.at(-1)!,
    events: [
      {
        sequence,
        source: "unattributed",
        steps: [
          {
            stepType: "replace",
            from: 1,
            to,
            slice: { content: [{ type: "text", text: restoredText }] },
            removedSha256,
          },
        ],
        beforeDocumentHash: before,
        afterDocumentHash: after,
      },
    ],
    captureContext: { editorModel: "prosemirror", transactionFormat: EDIT_STEP_FORMAT_V1 },
    evidenceProfileId: "standard-v1",
  });
  const hash = await sha256WebCrypto(restore);
  const segments = [...work.segments, restore];
  return {
    work,
    segments,
    head: { segmentHash: hash, segmentCount: segments.length },
  };
}

describe("a restore of an earlier version in the record (SRV-VRACANJE-VERZIJE-DNEVNIK)", () => {
  it("replays as one change of the source unattributed, never as typing steps or a paste", async () => {
    const { segments, head, work } = await recordWithRestore();
    // The restore chains onto the typed record: no break, the head it names.
    expect(await verifyEvidenceChainV2(segments, head)).toStrictEqual({
      ok: true,
      head,
      discontinuities: [],
    });
    const verified = await Promise.all(
      segments.map(async (segment) => {
        const result = await verifyCanonicalEvidencePayloadV2(segment);
        if (!result.ok) throw new Error("invalid segment");
        return { segmentHash: result.sha256, segment: result.segment };
      }),
    );
    // The three typed revisions are three insert steps of the editor; the
    // restore adds exactly one more step, not one per character or word.
    expect(
      verified.flatMap(({ segment }) =>
        segment.events.flatMap((event) =>
          event.steps.map((step) => [
            (step as { to: number }).to > (step as { from: number }).from ? "replace" : "insert",
            event.source,
          ]),
        ),
      ),
    ).toStrictEqual([
      ["insert", "editor"],
      ["insert", "editor"],
      ["insert", "editor"],
      ["replace", "unattributed"],
    ]);
    // After it the document is exactly revision 1, the version restored.
    const restored = await readDocumentAtRevision({
      initialDocument: JSON.parse(REVISION_ZERO_V2_JCS) as JcsJsonValue,
      segments: verified,
      revision: segments.length,
      replayer: createEditStepsV1OnV2Replayer(),
      checkpoint: null,
    });
    expect(restored).toMatchObject({
      ok: true,
      canonicalDocument: work.documents[1],
      documentSha256: await sha256WebCrypto(work.documents[1]!),
    });
    expect(work.documents).toHaveLength(TEXTS.length + 1);
  });

  it("is no paste in the process summary nor in the largest paste, whatever the threshold", async () => {
    const { segments, head } = await recordWithRestore();
    const summary = await projectProcessSummary({
      payloads: segments,
      head,
      thresholds: THRESHOLDS,
    });
    if (!summary.ok) throw new Error(summary.reason);
    expect(summary.summary.pastes).toStrictEqual({
      evidenceKind: "observed",
      listedAboveCharacters: 0,
      listed: [],
      smallerCount: 0,
    });
    const verified = await Promise.all(
      segments.map((segment) =>
        verifyCanonicalEvidencePayloadV2(new TextEncoder().encode(segment)),
      ),
    );
    const parsed = verified.map((result) => {
      if (!result.ok) throw new Error("invalid segment");
      return result.segment;
    });
    expect(pasteAndDeletionCounts(parsed).largestPasteCharacters).toBe(0);
  });

  it("tells the restore from typing that brings the text back to an earlier revision", async () => {
    // Review of #1655: type a word and delete it, and the revision has the text
    // of an earlier one, so the record of a later restore can name it. Only the
    // restore's own segment has the shape of a restore.
    const { segments, work } = await recordWithRestore();
    const typedFrom = 1 + [...TEXTS.slice(0, 2).join("")].length;
    const typedTo = 1 + [...TEXTS.join("")].length;
    const current = createEditStepsV1OnV2Replayer().load(
      JSON.parse(work.documents.at(-1)!) as JcsJsonValue,
    );
    const before = await sha256WebCrypto(work.documents.at(-1)!);
    const after = await sha256WebCrypto(work.documents[2]!);
    const sequence = TEXTS.length + 1;
    const deleted = canonicalEvidenceSegmentV2({
      evidenceSchema: EVIDENCE_SEGMENT_SCHEMA_V2,
      canonicalization: EVIDENCE_CANONICALIZATION_V2,
      hashAlgorithm: EVIDENCE_HASH_ALGORITHM_V2,
      documentId: "dokument-izmisljeni-v2",
      sessionId: "sesija-izmisljena-v2",
      segmentId: `odsjecak-izmisljeni-v2-${sequence}`,
      sequenceFrom: sequence,
      sequenceTo: sequence,
      observedStartedAt: "2026-11-20T10:00:00.000Z",
      observedEndedAt: "2026-11-20T10:00:00.000Z",
      initialDocumentHash: before,
      finalDocumentHash: after,
      predecessorSegmentHash: work.hashes.at(-1)!,
      events: [
        {
          sequence,
          source: "editor",
          steps: [
            {
              stepType: "replace",
              from: typedFrom,
              to: typedTo,
              removedSha256: await sha256WebCrypto(
                canonicalizeJcs(current.doc.slice(typedFrom, typedTo).toJSON() as JcsJsonValue),
              ),
            },
          ],
          beforeDocumentHash: before,
          afterDocumentHash: after,
        },
      ],
      captureContext: { editorModel: "prosemirror", transactionFormat: EDIT_STEP_FORMAT_V1 },
      evidenceProfileId: "standard-v1",
    });
    const parse = async (text: string) => {
      const verified = await verifyCanonicalEvidencePayloadV2(new TextEncoder().encode(text));
      if (!verified.ok) throw new Error("invalid segment");
      return verified.segment;
    };
    const typedBack = await parse(deleted);
    // The deletion lands exactly on the text of revision 2, as a restore of it would.
    expect(typedBack.finalDocumentHash).toBe(after);
    expect(restoreShaped(typedBack)).toBe(false);
    expect(restoreShaped(await parse(segments.at(-1)!))).toBe(true);
    for (const typed of segments.slice(0, -1))
      expect(restoreShaped(await parse(typed))).toBe(false);
  });

  it("control: the same replacement recorded as a paste is listed as one", async () => {
    const { segments, head } = await recordWithRestore();
    const asPaste = segments.at(-1)!.replace('"source":"unattributed"', '"source":"paste"');
    const hash = await sha256WebCrypto(asPaste);
    const summary = await projectProcessSummary({
      payloads: [...segments.slice(0, -1), asPaste],
      head: { segmentHash: hash, segmentCount: head.segmentCount },
      thresholds: THRESHOLDS,
    });
    if (!summary.ok) throw new Error(summary.reason);
    expect(summary.summary.pastes.listed).toHaveLength(1);
  });
});
