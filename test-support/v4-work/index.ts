// KR-V4-SRV: an invented record of a work of document v4, as capture writes
// it for a work student.work.open opens since the switch to v4
// (20261221230000_open_work_v4.sql): it starts at revision 0 of document v4
// and records its steps in ductus-edit-steps-v4 (v4 §9 and §11). The steps
// are applied by the server's own v4 replayer, so every hash is the real one.
// Every id and text below is made up.
import {
  canonicalEvidenceSegmentV2,
  canonicalizeJcs,
  EDIT_STEP_FORMAT_V4,
  EVIDENCE_CANONICALIZATION_V2,
  EVIDENCE_HASH_ALGORITHM_V2,
  EVIDENCE_SEGMENT_SCHEMA_V2,
  type JcsJsonValue,
  REVISION_ZERO_V4_JCS,
  sha256WebCrypto,
} from "../../server/domain/index.ts";
import { createEditStepsV4Replayer } from "../../server/external/storage/index.ts";

export const V4_WORK_DOCUMENT = "dokument-izmisljeni-v4";

/** Texts typed one per segment at the end of the one paragraph of revision 0. */
export const V4_WORK_TEXTS = ["Izmisljeni ", "odlomak ", "v4."] as const;

export type V4Work = {
  /** The exact canonical text of each segment, in chain order. */
  segments: string[];
  hashes: string[];
  /** The canonical document at each revision: 0 is revision 0 of document v4. */
  documents: string[];
  head: { segmentHash: string; segmentCount: number };
};

/**
 * One segment of one event per text. `formats[i]` is the format segment i
 * names (`ductus-edit-steps-v4` unless a test asks for another to see it
 * refused); the steps are the same v4 steps either way.
 */
export async function buildV4Work(
  options: { texts?: readonly string[]; formats?: readonly string[] } = {},
): Promise<V4Work> {
  const replayer = createEditStepsV4Replayer();
  const texts = options.texts ?? V4_WORK_TEXTS;
  let document = replayer.load(JSON.parse(REVISION_ZERO_V4_JCS) as JcsJsonValue);
  if (canonicalizeJcs(replayer.toCanonical(document)) !== REVISION_ZERO_V4_JCS) {
    throw new Error("not revision 0 of document v4");
  }
  let typed = 0;
  const documents = [REVISION_ZERO_V4_JCS];
  const segments: string[] = [];
  const hashes: string[] = [];
  for (const [index, text] of texts.entries()) {
    const sequence = 1 + index;
    const before = await sha256WebCrypto(documents.at(-1)!);
    // Position 1 is the start of the paragraph's text.
    const at = 1 + typed;
    const steps = [
      { stepType: "replace", from: at, to: at, slice: { content: [{ type: "text", text }] } },
    ];
    const event = { sequence, source: "editor" as const, steps };
    document = replayer.apply(document, {
      ...event,
      beforeDocumentHash: before,
      afterDocumentHash: "",
    } as never);
    typed += [...text].length;
    const canonical = canonicalizeJcs(replayer.toCanonical(document));
    const after = await sha256WebCrypto(canonical);
    documents.push(canonical);
    const payload = canonicalEvidenceSegmentV2({
      evidenceSchema: EVIDENCE_SEGMENT_SCHEMA_V2,
      canonicalization: EVIDENCE_CANONICALIZATION_V2,
      hashAlgorithm: EVIDENCE_HASH_ALGORITHM_V2,
      documentId: V4_WORK_DOCUMENT,
      sessionId: "sesija-izmisljena-v4",
      segmentId: `odsjecak-izmisljeni-v4-${sequence}`,
      sequenceFrom: sequence,
      sequenceTo: sequence,
      observedStartedAt: "2026-11-30T10:00:00.000Z",
      observedEndedAt: "2026-11-30T10:00:00.000Z",
      initialDocumentHash: before,
      finalDocumentHash: after,
      predecessorSegmentHash: hashes.at(-1) ?? null,
      events: [{ ...event, beforeDocumentHash: before, afterDocumentHash: after }],
      captureContext: {
        editorModel: "prosemirror",
        transactionFormat: (options.formats?.[index] ?? EDIT_STEP_FORMAT_V4) as never,
      },
      evidenceProfileId: "standard-v1",
    });
    segments.push(payload);
    hashes.push(await sha256WebCrypto(payload));
  }
  return {
    segments,
    hashes,
    documents,
    head: { segmentHash: hashes.at(-1)!, segmentCount: hashes.length },
  };
}
