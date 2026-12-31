// ED-NOV-05-SRV: an invented record of a work of document v5, as capture writes
// it: it starts at revision 0 of document v5 and records its steps in
// ductus-edit-steps-v5, one segment per paragraph. The steps are applied by the
// server's own v5 replayer, so every hash is the real one. Every id is made up,
// and the texts are the caller's.
import { Transform } from "@tiptap/pm/transform";

import {
  canonicalEvidenceSegmentV2,
  canonicalizeJcs,
  EDIT_STEP_FORMAT_V5,
  EVIDENCE_CANONICALIZATION_V2,
  EVIDENCE_HASH_ALGORITHM_V2,
  EVIDENCE_SEGMENT_SCHEMA_V2,
  type EvidenceStepV2,
  type JcsJsonValue,
  REVISION_ZERO_V5_JCS,
  sha256WebCrypto,
} from "../../server/domain/index.ts";
import { createEditStepsV5Replayer, editStepJsonV4 } from "../../server/external/storage/index.ts";

export type V5Work = {
  /** The exact canonical text of each segment, in chain order. */
  segments: string[];
  hashes: string[];
  /** The canonical document at each revision: 0 is revision 0 of document v5. */
  documents: string[];
};

/** The id of the paragraph segment `sequence` writes; the first one is revision 0's own. */
export const v5ParagraphId = (sequence: number): string =>
  `aaaaaaaa-aaaa-4aaa-8aaa-${String(sequence).padStart(12, "0")}`;

export async function buildV5Work(
  documentId: string,
  paragraphs: readonly string[],
): Promise<V5Work> {
  const replayer = createEditStepsV5Replayer();
  let state = replayer.load(JSON.parse(REVISION_ZERO_V5_JCS) as JcsJsonValue);
  const schema = state.doc.type.schema;
  const documents = [REVISION_ZERO_V5_JCS];
  const segments: string[] = [];
  const hashes: string[] = [];
  for (const [index, paragraph] of paragraphs.entries()) {
    const sequence = index + 1;
    const tr = new Transform(state.doc);
    if (index === 0) {
      tr.insert(1, schema.text(paragraph));
    } else {
      const at = tr.doc.content.size;
      tr.insert(at, schema.nodes.paragraph!.create({ nodeId: null }, schema.text(paragraph)));
      tr.setNodeAttribute(at, "nodeId", v5ParagraphId(sequence));
    }
    const steps = tr.steps.map((step) => editStepJsonV4(step.toJSON()) as EvidenceStepV2);
    const event = { sequence, source: "editor" as const, steps };
    const before = await sha256WebCrypto(documents.at(-1)!);
    state = replayer.apply(state, {
      ...event,
      beforeDocumentHash: before,
      afterDocumentHash: "",
    } as never);
    const canonical = canonicalizeJcs(replayer.toCanonical(state));
    const after = await sha256WebCrypto(canonical);
    documents.push(canonical);
    const payload = canonicalEvidenceSegmentV2({
      evidenceSchema: EVIDENCE_SEGMENT_SCHEMA_V2,
      canonicalization: EVIDENCE_CANONICALIZATION_V2,
      hashAlgorithm: EVIDENCE_HASH_ALGORITHM_V2,
      documentId,
      sessionId: "sesija-izmisljena-v5",
      segmentId: `odsjecak-izmisljeni-v5-${sequence}`,
      sequenceFrom: sequence,
      sequenceTo: sequence,
      observedStartedAt: "2026-12-10T10:00:00.000Z",
      observedEndedAt: "2026-12-10T10:00:00.000Z",
      initialDocumentHash: before,
      finalDocumentHash: after,
      predecessorSegmentHash: hashes.at(-1) ?? null,
      events: [{ ...event, beforeDocumentHash: before, afterDocumentHash: after }],
      captureContext: { editorModel: "prosemirror", transactionFormat: EDIT_STEP_FORMAT_V5 },
      evidenceProfileId: "standard-v1",
    });
    segments.push(payload);
    hashes.push(await sha256WebCrypto(payload));
  }
  return { segments, hashes, documents };
}
