// SRV-DNEVNIK-NOCNA-PROVJERA: the check of one work's evidence chain, shared
// by the offline CLI (scripts/evidence-verify/chain.ts, DAN-1563) and the
// nightly job (../nightly-check). Moved here from the CLI word for word, so
// both run one implementation: every check is an existing function of
// server/domain/forensics (and the server's own step replayer, which checks
// each removed range against its removedSha256, B-12); this file only calls
// them in order and binds each receipt to its segment.
//
// Steps, stopping at the first break: verifyEvidenceChainV2 (JCS, hash,
// predecessor, head) and no break in event numbers or document hash; one
// signed receipt v2 per segment under the trusted keys, bound to it field by
// field; findEvidenceStartBreakV2 and replayEvidenceSegmentsV2 from the
// starting document. A caller that knows which package it asked for and the
// domain it serves (the nightly job) puts them in the source as `expected`:
// then every
// receipt must name that package and domain, the first one included
// (`receipt_segment_mismatch`, detail `evidencePackageId` or
// `evidenceDomainId`). Without it (the CLI), the first receipt sets both for
// the rest, as before. A failure names a closed code and the place of the
// break (segment, event number, a closed reason or field name), never an
// input value. The daily Merkle root is the CLI's own last step. The server's
// step replayers (external/storage) are given by the caller through
// chainStepReplayers: this area imports only types from there. A slides or
// spreadsheet work is replayed by this area's own replayers (../slides,
// ../sheet), the ones the commit check and the submission verdict use.
import {
  EDIT_STEP_FORMAT_V1,
  EDIT_STEP_FORMAT_V3,
  EDIT_STEP_FORMAT_V4,
  EDIT_STEP_FORMAT_V5,
  findEvidenceStartBreakV2,
  isSignedEvidenceReceiptV2,
  replayEvidenceSegmentsV2,
  REVISION_ZERO_JCS,
  REVISION_ZERO_V2_JCS,
  REVISION_ZERO_V2_SHA256,
  REVISION_ZERO_V3_JCS,
  REVISION_ZERO_V4_JCS,
  REVISION_ZERO_V5_JCS,
  SHEET_STEP_FORMAT_V1,
  sheetRevisionZeroDocument,
  SLIDE_STEP_FORMAT_V1,
  SLIDES_REVISION_ZERO_JCS,
  canonicalizeJcs,
  verifyCanonicalEvidencePayloadV2,
  verifyEvidenceChainV2,
  verifySignedEvidenceReceiptV2,
  type EvidenceChainHeadV2,
  type EvidenceDomainKey,
  type EvidenceReplayResultV2,
  type EvidenceSegment,
  type EvidenceStepReplayerV2,
  type JcsJsonValue,
  type SignedEvidenceReceiptV2,
  type VerifiedEvidencePayloadV2,
} from "../../domain/index.ts";
import { sheetStepReplayer } from "../sheet/index.ts";
import { slidesStepReplayer } from "../slides/index.ts";

/** A part of the chain its source could not give (the CLI's file problems). */
export type ChainReadProblem = "file_unreadable" | "file_too_large" | "invalid_document";

/** The closed codes of a break in the chain itself. */
export type ChainVerifyProblem =
  // verifyEvidenceChainV2
  | "too_large"
  | "invalid_segment"
  | "predecessor_mismatch"
  | "document_mismatch"
  | "head_mismatch"
  // a break in event numbers or document hash, also before the first segment
  | "record_break"
  // receipts
  | "receipt_count_mismatch"
  | "receipt_malformed"
  | "receipt_refused"
  | "receipt_segment_mismatch"
  // replayEvidenceSegmentsV2
  | "unsupported_format"
  | "invalid_document"
  | "step_failed"
  | "document_hash_mismatch";

/** Where the check stopped: 1-based segment, event number, receipt field or reason. */
export type ChainBreak = {
  segment: number | null;
  sequence: number | null;
  /** The refusal of verifySignedEvidenceReceiptV2, or the receipt field that does not match. */
  detail: string | null;
};

export type ChainRead<T> = { ok: true; value: T } | { ok: false; problem: ChainReadProblem };

/**
 * One work's chain as its source holds it. Receipts and the starting document
 * are asked in the order the check needs them, so a source that reads files
 * reads none after the first break.
 */
export type ChainSource = {
  /** The stored segment bytes, in chain order. */
  readonly segments: readonly Uint8Array[];
  /** The head the server recorded; null for an empty record. */
  readonly head: EvidenceChainHeadV2 | null;
  /** How many receipts the source holds; one per segment is expected. */
  readonly receiptCount: number;
  /** Receipt `index` (0-based) as parsed JSON; undefined when it is no JSON. */
  readonly receipt: (index: number) => Promise<ChainRead<unknown>>;
  /** The given starting document, boxed (a document `null` is still given), or null for revision 0. */
  readonly initialDocument: () => Promise<ChainRead<{ document: JcsJsonValue } | null>>;
  /** The trusted keys (EvidenceDomainKey), from outside the record. */
  readonly keys: readonly EvidenceDomainKey[];
  /**
   * The package the caller asked for and the domain it serves, from outside the
   * record (the nightly job: the ID of its list and the worker's domain). Every
   * receipt, the first one included, must name them. Absent (the CLI), the
   * first receipt sets both for the rest.
   */
  readonly expected?: ChainExpected | null;
};

export type ChainVerifySummary = {
  segments: number;
  headSegmentHash: string | null;
  receipts: number;
  receiptKeyIds: string[];
  transactionFormat: string | null;
  finalDocumentSha256: string;
};

export type ChainVerifyResult =
  | {
      ok: true;
      summary: ChainVerifySummary;
      /** The payload digest of each receipt by receipt id, for the Merkle step. */
      digests: ReadonlyMap<string, string>;
    }
  | { ok: false; problem: ChainVerifyProblem | ChainReadProblem; at: ChainBreak | null };

/** The package and domain a caller asked for: every receipt of the chain must name them. */
export type ChainExpected = {
  readonly evidencePackageId: string;
  readonly evidenceDomainId: string;
};

/** The first of package and domain a receipt names otherwise than `expected`, or null. */
export function receiptBindingMismatch(
  payload: { readonly evidencePackageId?: unknown; readonly evidenceDomainId?: unknown },
  expected: ChainExpected,
): "evidencePackageId" | "evidenceDomainId" | null {
  if (payload.evidencePackageId !== expected.evidencePackageId) return "evidencePackageId";
  if (payload.evidenceDomainId !== expected.evidenceDomainId) return "evidenceDomainId";
  return null;
}

/** The receipt fields that must repeat the segment they confirm, in this order. */
function receiptSegmentMismatch(
  receipt: SignedEvidenceReceiptV2,
  verified: VerifiedEvidencePayloadV2,
  previous: { hash: string; receiptId: string; packageId: string; domainId: string } | null,
  expected: ChainExpected | null,
): string | null {
  const payload = receipt.payload;
  const segment = verified.segment;
  const fields: [string, unknown, unknown][] = [
    ["segmentHash", payload.segmentHash, verified.sha256],
    ["predecessorSegmentHash", payload.predecessorSegmentHash, previous?.hash ?? null],
    ["previousReceiptId", payload.previousReceiptId, previous?.receiptId ?? null],
    ["documentId", payload.documentId, segment.documentId],
    ["sessionId", payload.sessionId, segment.sessionId],
    ["segmentId", payload.segmentId, segment.segmentId],
    ["evidenceSchema", payload.evidenceSchema, segment.evidenceSchema],
    ["evidenceProfileId", payload.evidenceProfileId, segment.evidenceProfileId],
    ["sequenceFrom", payload.sequenceFrom, segment.sequenceFrom],
    ["sequenceTo", payload.sequenceTo, segment.sequenceTo],
    ["eventCount", payload.eventCount, segment.events.length],
    ["payloadBytes", payload.payloadBytes, verified.byteLength],
    [
      "evidencePackageId",
      payload.evidencePackageId,
      expected?.evidencePackageId ?? previous?.packageId ?? payload.evidencePackageId,
    ],
    [
      "evidenceDomainId",
      payload.evidenceDomainId,
      expected?.evidenceDomainId ?? previous?.domainId ?? payload.evidenceDomainId,
    ],
  ];
  return fields.find(([, actual, wanted]) => actual !== wanted)?.[0] ?? null;
}

type Replay = {
  revisionZero: string;
  start: (
    initial: JcsJsonValue,
    first: EvidenceSegment,
  ) => ReturnType<typeof findEvidenceStartBreakV2<unknown>>;
  replay: (
    initial: JcsJsonValue,
    segments: readonly EvidenceSegment[],
  ) => Promise<EvidenceReplayResultV2>;
};

const DOCUMENT_V2 = 2;

/**
 * The document version of a record: v2 when its first segment starts at
 * revision 0 of document v2 (`initialDocumentHash`), or when the given
 * starting document declares schema 2 (that document is tied to the first
 * segment by its hash before any step is read); otherwise 1, as before. The
 * version only picks the reader: a start of another document is still a
 * `record_break` and a segment of another format still `unsupported_format`.
 */
function documentVersionOf(first: EvidenceSegment | undefined, initial: unknown): number {
  if (first?.initialDocumentHash === REVISION_ZERO_V2_SHA256) return DOCUMENT_V2;
  const declared =
    typeof initial === "object" && initial !== null && !Array.isArray(initial)
      ? (initial as { schemaVersion?: unknown }).schemaVersion
      : undefined;
  return declared === DOCUMENT_V2 ? DOCUMENT_V2 : 1;
}

function replayOf<T>(replayer: EvidenceStepReplayerV2<T>, revisionZero: string): Replay {
  return {
    revisionZero,
    start: (initial, first) => findEvidenceStartBreakV2(initial, first, replayer),
    replay: (initial, segments) => replayEvidenceSegmentsV2(initial, segments, replayer),
  };
}

/** The server's step replayers, bound once (chainStepReplayers); opaque to the caller. */
export type ChainStepReplayers = {
  readonly v1: () => Replay;
  readonly v1OnV2: () => Replay;
  readonly v3: () => Replay;
  readonly v4: () => Replay;
  readonly v5: () => Replay;
};

/**
 * Binds the server's step replayer factories of external/storage
 * (`createEditStepsV1Replayer`, `createEditStepsV1OnV2Replayer`,
 * `createEditStepsV3Replayer`, `createEditStepsV4Replayer`,
 * `createEditStepsV5Replayer`); each check makes
 * fresh replayers, as the CLI always did.
 */
export function chainStepReplayers<TV1, TV12, TV3, TV4, TV5>(factories: {
  readonly v1: () => EvidenceStepReplayerV2<TV1>;
  readonly v1OnV2: () => EvidenceStepReplayerV2<TV12>;
  readonly v3: () => EvidenceStepReplayerV2<TV3>;
  readonly v4: () => EvidenceStepReplayerV2<TV4>;
  readonly v5: () => EvidenceStepReplayerV2<TV5>;
}): ChainStepReplayers {
  return Object.freeze({
    v1: () => replayOf(factories.v1(), REVISION_ZERO_JCS),
    v1OnV2: () => replayOf(factories.v1OnV2(), REVISION_ZERO_V2_JCS),
    v3: () => replayOf(factories.v3(), REVISION_ZERO_V3_JCS),
    v4: () => replayOf(factories.v4(), REVISION_ZERO_V4_JCS),
    v5: () => replayOf(factories.v5(), REVISION_ZERO_V5_JCS),
  });
}

/**
 * The server's replayer and revision 0 of one transaction format over a
 * document version, or null. A work of document v2 records
 * `ductus-edit-steps-v1` (v4 §9 t. 9), read over document v2
 * (SRV-33B-POTROSACI, as SRV-33C reads a submission); v1 steps over any other
 * version are read over document v1, as before, and v3 steps over document v3.
 * v4 steps are read over document v4 (KR-V4-SRV: every text work opened since
 * 20261221230000_open_work_v4.sql), with the server's own v4 replayer, and
 * v5 steps over document v5 (ED-OGL-POPISI-SRV-2) with the v5 replayer.
 * A slides work (`ductus-slide-steps-v1`) and a spreadsheet work
 * (`ductus-sheet-steps-v1`) are read from their own revision 0, whatever the
 * document version, with the replayers the commit check uses.
 */
function replayerFor(
  replayers: ChainStepReplayers,
  format: string,
  documentVersion: number,
): Replay | null {
  if (format === EDIT_STEP_FORMAT_V1 && documentVersion === DOCUMENT_V2) return replayers.v1OnV2();
  if (format === EDIT_STEP_FORMAT_V1) return replayers.v1();
  if (format === EDIT_STEP_FORMAT_V3) return replayers.v3();
  if (format === EDIT_STEP_FORMAT_V4) return replayers.v4();
  if (format === EDIT_STEP_FORMAT_V5) return replayers.v5();
  if (format === SLIDE_STEP_FORMAT_V1)
    return replayOf(slidesStepReplayer, SLIDES_REVISION_ZERO_JCS);
  if (format === SHEET_STEP_FORMAT_V1) {
    return replayOf(
      sheetStepReplayer,
      canonicalizeJcs(sheetRevisionZeroDocument() as unknown as JcsJsonValue),
    );
  }
  return null;
}

/**
 * Checks one work's chain: segments, receipts, replay. Never throws for input
 * it is given. With `source.expected`, every receipt must name that package
 * and domain; without it, the first receipt sets them for the rest. A receipt
 * is checked in full unless the caller brings `verifyReceipt`: only the nightly
 * job does (../receipt-run), the offline check never.
 */
export async function verifyEvidenceChainSource(
  source: ChainSource,
  replayers: ChainStepReplayers,
  verifyReceipt: typeof verifySignedEvidenceReceiptV2 = verifySignedEvidenceReceiptV2,
): Promise<ChainVerifyResult> {
  const expected = source.expected ?? null;
  const refuse = (
    problem: ChainVerifyProblem | ChainReadProblem,
    at: Partial<ChainBreak> | null = null,
  ): ChainVerifyResult => ({
    ok: false,
    problem,
    at:
      at === null
        ? null
        : { segment: at.segment ?? null, sequence: at.sequence ?? null, detail: at.detail ?? null },
  });

  // 1. The chain of stored bytes: JCS, hash, predecessor, head.
  const payloads = source.segments;
  const chain = await verifyEvidenceChainV2(payloads, source.head);
  if (!chain.ok) {
    return refuse(chain.reason, { segment: chain.index === null ? null : chain.index + 1 });
  }
  const [firstBreak] = chain.discontinuities;
  if (firstBreak !== undefined) {
    return refuse("record_break", {
      segment: firstBreak.index + 1,
      sequence: firstBreak.sequenceFrom,
    });
  }
  const verified: VerifiedEvidencePayloadV2[] = [];
  for (const payload of payloads) {
    const one = await verifyCanonicalEvidencePayloadV2(payload);
    // Already passed in the chain check; a second answer would be a fault here.
    if (!one.ok) return refuse("invalid_segment", { segment: verified.length + 1 });
    verified.push(one);
  }

  // 2. One signed receipt v2 per segment, under the trusted keys, bound to it.
  if (source.receiptCount !== verified.length) return refuse("receipt_count_mismatch");
  const keyIds: string[] = [];
  const digests = new Map<string, string>();
  let previous: { hash: string; receiptId: string; packageId: string; domainId: string } | null =
    null;
  for (let index = 0; index < verified.length; index += 1) {
    const segment = index + 1;
    const read = await source.receipt(index);
    if (!read.ok) return refuse(read.problem, { segment });
    const receipt = read.value;
    if (!isSignedEvidenceReceiptV2(receipt)) return refuse("receipt_malformed", { segment });
    // A receipt of another package or domain is no receipt of this work, however well it is signed.
    const binding = expected === null ? null : receiptBindingMismatch(receipt.payload, expected);
    if (binding !== null) return refuse("receipt_segment_mismatch", { segment, detail: binding });
    const verification = await verifyReceipt(
      receipt,
      {
        documentId: verified[index]!.segment.documentId,
        // A receipt names its commit; the record holds nothing else to compare them with.
        clientTransactionId: receipt.payload.clientTransactionId,
        revision: receipt.payload.revision,
        evidenceDomainId:
          expected?.evidenceDomainId ?? previous?.domainId ?? receipt.payload.evidenceDomainId,
      },
      source.keys,
    );
    if (!verification.ok) {
      return refuse("receipt_refused", { segment, detail: verification.reason });
    }
    const mismatch = receiptSegmentMismatch(receipt, verified[index]!, previous, expected);
    if (mismatch !== null) return refuse("receipt_segment_mismatch", { segment, detail: mismatch });
    keyIds.push(receipt.signature.keyId);
    digests.set(receipt.payload.receiptId, receipt.payloadDigestSha256);
    previous = {
      hash: verified[index]!.sha256,
      receiptId: receipt.payload.receiptId,
      packageId: receipt.payload.evidencePackageId,
      domainId: receipt.payload.evidenceDomainId,
    };
  }

  // 3. Replay from the starting document; the replayer checks every removed range (B-12).
  const segments: EvidenceSegment[] = verified.map((one) => one.segment);
  const format = segments[0]?.captureContext.transactionFormat ?? EDIT_STEP_FORMAT_V1;
  const given = await source.initialDocument();
  if (!given.ok) return refuse(given.problem);
  const chosen = replayerFor(
    replayers,
    format,
    documentVersionOf(segments[0], given.value?.document),
  );
  if (chosen === null) return refuse("unsupported_format", { segment: 1 });
  const initial =
    given.value === null ? (JSON.parse(chosen.revisionZero) as JcsJsonValue) : given.value.document;
  let transactionFormat: string | null = null;
  if (segments.length > 0) {
    transactionFormat = format;
    const start = await chosen.start(initial, segments[0]!);
    if (!start.ok) return refuse("invalid_document");
    if (start.discontinuity !== null) {
      return refuse("record_break", { segment: 1, sequence: segments[0]!.sequenceFrom });
    }
  }
  const replay = await chosen.replay(initial, segments);
  if (!replay.ok) {
    return refuse(replay.reason, {
      segment: replay.segmentIndex === null ? null : replay.segmentIndex + 1,
      sequence: replay.sequence,
    });
  }

  return {
    ok: true,
    summary: {
      segments: segments.length,
      headSegmentHash: chain.head?.segmentHash ?? null,
      receipts: keyIds.length,
      receiptKeyIds: keyIds,
      transactionFormat,
      finalDocumentSha256: replay.documentSha256,
    },
    digests,
  };
}
