// SRV-33B-POTROSACI: an invented record of a work of document v2, as capture
// writes it: it starts at revision 0 of document v2 and records its steps in
// ductus-edit-steps-v1, the one format a work of document v2 records (v4 §9
// t. 9, FORMAT_OF_WORK). The steps are applied by the server's own v1-on-v2
// replayer (SRV-33C), so every hash is the real one. Shared by the tests of
// the consumers of the replay (compare, worker checkpoints, projections and
// the offline chain check). Every id and text below is made up.
import {
  canonicalEvidenceSegmentV2,
  canonicalizeJcs,
  EDIT_STEP_FORMAT_V1,
  EVIDENCE_CANONICALIZATION_V2,
  EVIDENCE_HASH_ALGORITHM_V2,
  EVIDENCE_SEGMENT_SCHEMA_V2,
  type JcsJsonValue,
  REVISION_ZERO_V2_JCS,
  sha256WebCrypto,
} from "../../server/domain/index.ts";
import { createEditStepsV1OnV2Replayer } from "../../server/external/storage/index.ts";

export const V2_WORK_DOCUMENT = "dokument-izmisljeni-v2";

/** Texts typed one per segment at the end of the one paragraph of revision 0. */
export const V2_WORK_TEXTS = ["Prvi izmisljeni ", "odlomak ", "lorem."] as const;

export type V2Work = {
  /** The exact canonical text of each segment, in chain order. */
  segments: string[];
  hashes: string[];
  /** The canonical document at each revision: 0 is revision 0 of document v2. */
  documents: string[];
  head: { segmentHash: string; segmentCount: number };
};

/**
 * One segment of one event per text. `formats[i]` is the format segment i
 * names (`ductus-edit-steps-v1` unless a test asks for another to see it
 * refused); the steps are the same v1 steps either way.
 */
export async function buildV2Work(
  options: {
    texts?: readonly string[];
    formats?: readonly string[];
    documentId?: string;
    /** The sequence of the first event: above 1, history before the record is not in it. */
    firstSequence?: number;
    /**
     * Text typed before the record starts, not in it: `documents[0]` is then
     * that document of version 2, not revision 0.
     */
    startAfter?: string;
  } = {},
): Promise<V2Work> {
  const replayer = createEditStepsV1OnV2Replayer();
  const texts = options.texts ?? V2_WORK_TEXTS;
  const documentId = options.documentId ?? V2_WORK_DOCUMENT;
  let document = replayer.load(JSON.parse(REVISION_ZERO_V2_JCS) as JcsJsonValue);
  if (canonicalizeJcs(replayer.toCanonical(document)) !== REVISION_ZERO_V2_JCS) {
    throw new Error("not revision 0 of document v2");
  }
  let typed = 0;
  if (options.startAfter !== undefined) {
    const text = options.startAfter;
    const steps = [
      { stepType: "replace", from: 1, to: 1, slice: { content: [{ type: "text", text }] } },
    ];
    document = replayer.apply(document, { sequence: 1, source: "editor", steps } as never);
    typed = [...text].length;
  }
  const documents = [canonicalizeJcs(replayer.toCanonical(document))];
  const segments: string[] = [];
  const hashes: string[] = [];
  for (const [index, text] of texts.entries()) {
    const sequence = (options.firstSequence ?? 1) + index;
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
      documentId,
      sessionId: "sesija-izmisljena-v2",
      segmentId: `odsjecak-izmisljeni-v2-${sequence}`,
      sequenceFrom: sequence,
      sequenceTo: sequence,
      observedStartedAt: "2026-11-20T10:00:00.000Z",
      observedEndedAt: "2026-11-20T10:00:00.000Z",
      initialDocumentHash: before,
      finalDocumentHash: after,
      predecessorSegmentHash: hashes.at(-1) ?? null,
      events: [{ ...event, beforeDocumentHash: before, afterDocumentHash: after }],
      captureContext: {
        editorModel: "prosemirror",
        transactionFormat: (options.formats?.[index] ??
          EDIT_STEP_FORMAT_V1) as typeof EDIT_STEP_FORMAT_V1,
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

/** What a replay projection (server/domain/projection) needs of a step replayer. */
type ProjectionStepReplayer<TDocument> = {
  readonly transactionFormat: string;
  load(canonical: JcsJsonValue): TDocument;
  toCanonical(document: TDocument): JcsJsonValue;
  steps(
    document: TDocument,
    event: { steps: readonly unknown[] },
  ): AsyncIterable<{ document: TDocument; blockIds: readonly string[] }>;
  toView(document: TDocument): JcsJsonValue;
  blockText(document: TDocument, blockId: string): string | null;
};

type V2State = ReturnType<ReturnType<typeof createEditStepsV1OnV2Replayer>["load"]>;

/** The text of each top-level block, by its id. */
function blockTexts(state: V2State): Map<string, string> {
  const texts = new Map<string, string>();
  state.doc.forEach((block) => {
    const id: unknown = block.attrs.nodeId;
    if (typeof id === "string") texts.set(id, block.textContent);
  });
  return texts;
}

/**
 * The projections' view of ductus-edit-steps-v1 over document v2, for tests:
 * every step of an event applied on its own by the server's v1-on-v2 replayer
 * (nothing here applies a step itself); the blocks a step touched are those
 * whose text it changed.
 */
export function createReplayStepsV1OnV2(): ProjectionStepReplayer<V2State> {
  const replayer = createEditStepsV1OnV2Replayer();
  return {
    transactionFormat: replayer.transactionFormat,
    load: (canonical) => replayer.load(canonical),
    toCanonical: (state) => replayer.toCanonical(state),
    toView: (state) => state.doc.toJSON() as JcsJsonValue,
    async *steps(state, event) {
      let current = state;
      for (const step of event.steps) {
        const before = blockTexts(current);
        current = replayer.apply(current, { ...event, steps: [step] } as never);
        const after = blockTexts(current);
        const touched = [...new Set([...before.keys(), ...after.keys()])].filter(
          (id) => before.get(id) !== after.get(id),
        );
        yield { document: current, blockIds: touched.sort() };
      }
    },
    blockText: (state, blockId) => blockTexts(state).get(blockId) ?? null,
  };
}
