// PRIKAZ-RADA-SRV-POLJA: an invented chain of immutable segments of one text
// work, one segment per revision, each ending at the document hash a test
// names. The steps are not replayed: only the chain and the hashes the
// segments claim are real, which is what a reader of the final hash of a
// revision verifies. Every id and text below is made up.
import {
  canonicalEvidenceSegmentV2,
  EDIT_STEP_FORMAT_V1,
  EVIDENCE_CANONICALIZATION_V2,
  EVIDENCE_HASH_ALGORITHM_V2,
  EVIDENCE_SEGMENT_SCHEMA_V2,
  REVISION_ZERO_SHA256,
  sha256WebCrypto,
} from "../../server/domain/index.ts";

export type SegmentChain = {
  /** The exact canonical text of each segment, in chain order. */
  payloads: string[];
  hashes: string[];
};

/** Segment i is revision i + 1 and ends at `finals[i]`; the first starts at revision 0. */
export async function buildSegmentChain(
  documentId: string,
  finals: readonly string[],
): Promise<SegmentChain> {
  const payloads: string[] = [];
  const hashes: string[] = [];
  let initial = REVISION_ZERO_SHA256;
  for (const [index, final] of finals.entries()) {
    const sequence = index + 1;
    const payload = canonicalEvidenceSegmentV2({
      evidenceSchema: EVIDENCE_SEGMENT_SCHEMA_V2,
      canonicalization: EVIDENCE_CANONICALIZATION_V2,
      hashAlgorithm: EVIDENCE_HASH_ALGORITHM_V2,
      documentId,
      sessionId: "sesija-izmisljena",
      segmentId: `odsjecak-izmisljeni-${sequence}`,
      sequenceFrom: sequence,
      sequenceTo: sequence,
      observedStartedAt: "2026-11-20T12:00:00.000Z",
      observedEndedAt: "2026-11-20T12:00:00.000Z",
      initialDocumentHash: initial,
      finalDocumentHash: final,
      predecessorSegmentHash: hashes.at(-1) ?? null,
      events: [
        {
          sequence,
          source: "editor",
          steps: [
            {
              stepType: "replace",
              from: 1,
              to: 1,
              slice: { content: [{ type: "text", text: "Lorem" }] },
            },
          ],
          beforeDocumentHash: initial,
          afterDocumentHash: final,
        },
      ],
      captureContext: { editorModel: "prosemirror", transactionFormat: EDIT_STEP_FORMAT_V1 },
      evidenceProfileId: "standard-v1",
    });
    payloads.push(payload);
    hashes.push(await sha256WebCrypto(payload));
    initial = final;
  }
  return { payloads, hashes };
}
