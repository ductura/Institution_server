// SRV-DNEVNIK-NOCNA-PROVJERA: the check of one work's evidence chain, shared
// by the offline CLI (scripts/evidence-verify/chain.ts, DAN-1563) and the
// nightly job (../nightly-check). Moved here from the CLI word for word, so
// both run one implementation: every check is an existing function of
// server/domain/forensics (and the server's own step replayer, which checks
// each removed range against its removedSha256, B-12); this file only calls
// them in order and binds each receipt to its segment.
//
// Steps, stopping at the first break: verifyEvidenceChainLinkV2 (JCS, hash,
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
//
// IP-17: the segments may come in parts (verifyEvidenceChainInParts), so a
// long work is checked with one part in memory. What one part leaves to the
// next is the ChainSeam. The answer does not depend on where the parts are
// cut: a break found in one part still lets the later parts be checked for
// the steps that come before it (ChainStep).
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
  sha256OfJcs,
  sheetRevisionZeroDocument,
  SLIDE_STEP_FORMAT_V1,
  SLIDES_REVISION_ZERO_JCS,
  canonicalizeJcs,
  assertEvidenceChainHeadV2,
  sameEvidenceChainHeadV2,
  verifyCanonicalEvidencePayloadV2,
  verifyEvidenceChainLinkV2,
  verifySignedEvidenceReceiptV2,
  type EvidenceChainHeadV2,
  type EvidenceChainPositionV2,
  type EvidenceDomainKey,
  type EvidenceReplayResultV2,
  type EvidenceSegment,
  type EvidenceStepReplayerV2,
  type JcsJsonValue,
  type SignedEvidenceReceiptV2,
  type VerifiedEvidencePayloadV2,
} from "../../domain/index.ts";
import { replayInTurns } from "../replay-turns/index.ts";
import { sheetStepReplayer } from "../sheet/index.ts";
import { slidesStepReplayer } from "../slides/index.ts";

/** A part of the chain its source could not give (the CLI's file problems). */
export type ChainReadProblem = "file_unreadable" | "file_too_large" | "invalid_document";

/** The closed codes of a break in the chain itself. */
export type ChainVerifyProblem =
  // verifyEvidenceChainLinkV2 and the recorded head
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

/** One work's chain whose segments are given in parts, in chain order. */
export type ChainPartsSource = Omit<ChainSource, "segments"> & {
  /** How many segments all the parts hold together. */
  readonly segmentCount: number;
  /** Consecutive segments; the next part is asked for once this one is checked. */
  readonly parts: AsyncIterable<readonly Uint8Array[]> | Iterable<readonly Uint8Array[]>;
};

/**
 * Where a part that is checked on its own starts: what an earlier check left
 * behind. Nothing here is taken on trust: the segment and its receipt are
 * checked again, and the document must be the one the segment ends with.
 */
export type ChainPartStart = {
  /** How many segments come before the part. */
  readonly position: number;
  /** The stored bytes of the last of them. */
  readonly segment: Uint8Array;
  /** The hash its record names. */
  readonly segmentHash: string;
  /** Its receipt as parsed JSON. */
  readonly receipt: unknown;
  /** The saved canonical document at `position`. */
  readonly document: string;
};

/**
 * One part of a chain, checked on its own. The head and the receipts are those
 * of the part alone; `start` is null for the part at the start of the chain,
 * the only one that reads the starting document.
 */
export type ChainPartSource = Omit<ChainSource, "head" | "receipt"> & {
  readonly start: ChainPartStart | null;
  /** The hash the record names for the last segment of the part; null when it has none. */
  readonly endSegmentHash: string | null;
  /** Receipt `index` (0-based, in the part) as parsed JSON. */
  readonly receipt: ChainSource["receipt"];
};

export type ChainPartResult =
  | {
      ok: true;
      summary: ChainVerifySummary;
      /** The canonical document the part ends with: the start of the next one. */
      document: string;
      /** The payload digest of the last receipt; null for a part without segments. */
      lastReceiptDigest: string | null;
    }
  | {
      ok: false;
      /** `start_document_invalid`: the saved document does not fit; it says nothing about the chain. */
      problem: ChainVerifyProblem | ChainReadProblem | "start_document_invalid";
      at: ChainBreak | null;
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

/** What a receipt leaves to the one after it. */
type PreviousReceipt = {
  hash: string | null;
  receiptId: string | null;
  packageId: string;
  domainId: string;
};

/** The receipt fields that must repeat the segment they confirm, in this order. */
function receiptSegmentMismatch(
  receipt: SignedEvidenceReceiptV2,
  verified: VerifiedEvidencePayloadV2,
  previous: PreviousReceipt | null,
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
    replay: (initial, segments) =>
      replayEvidenceSegmentsV2(initial, segments, replayInTurns(replayer)),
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
 * The steps of the check in the order a single pass takes them. A single pass
 * ends one step over the whole chain before it starts the next, so of two
 * breaks it names the one of the earlier step, wherever it is in the chain.
 */
const ChainStep = Object.freeze({
  links: 1,
  head: 2,
  record: 3,
  receiptCount: 4,
  receipts: 5,
  replay: 6,
});

type Finding = {
  step: number;
  problem: ChainVerifyProblem | ChainReadProblem;
  at: ChainBreak | null;
};

/** What the parts checked so far leave to the next one. */
type ChainSeam = {
  position: EvidenceChainPositionV2 | null;
  receipt: PreviousReceipt | null;
  /** The replayer of the work and the document at `position`; null before the first segment. */
  replay: { chosen: Replay; format: string | null; canonical: string; sha256: string } | null;
  /** The break a single pass would name, as far as the chain is checked. */
  finding: Finding | null;
  readonly keyIds: string[];
  readonly digests: Map<string, string>;
};

function finding(
  step: number,
  problem: ChainVerifyProblem | ChainReadProblem,
  at: Partial<ChainBreak> | null = null,
): Finding {
  return {
    step,
    problem,
    at:
      at === null
        ? null
        : { segment: at.segment ?? null, sequence: at.sequence ?? null, detail: at.detail ?? null },
  };
}

/** Whether a step can still change the answer: only one before the break already found. */
const open = (seam: ChainSeam, step: number): boolean =>
  seam.finding === null || step < seam.finding.step;

/** 1. The chain of stored bytes: JCS, hash, predecessor, and at the last segment the head. */
async function checkLinks(
  source: ChainPartsSource,
  seam: ChainSeam,
  part: readonly Uint8Array[],
): Promise<VerifiedEvidencePayloadV2[]> {
  const verified: VerifiedEvidencePayloadV2[] = [];
  for (const payload of part) {
    const link = await verifyEvidenceChainLinkV2(seam.position, payload);
    if (!link.ok) {
      seam.finding = finding(ChainStep.links, link.reason, { segment: link.index + 1 });
      return verified;
    }
    if (link.discontinuity !== null && open(seam, ChainStep.record)) {
      seam.finding = finding(ChainStep.record, "record_break", {
        segment: link.discontinuity.index + 1,
        sequence: link.discontinuity.sequenceFrom,
      });
    }
    verified.push(link.verified);
    seam.position = link.position;
  }
  if ((seam.position?.segmentCount ?? 0) >= source.segmentCount) checkHead(source, seam);
  return verified;
}

function checkHead(source: ChainPartsSource, seam: ChainSeam): void {
  if (open(seam, ChainStep.head) && !sameEvidenceChainHeadV2(seam.position, source.head)) {
    seam.finding = finding(ChainStep.head, "head_mismatch", {});
  }
}

/** 2. One signed receipt v2 per segment, under the trusted keys, bound to it. */
async function checkReceipts(
  source: ChainPartsSource,
  seam: ChainSeam,
  first: number,
  verified: readonly VerifiedEvidencePayloadV2[],
  verifyReceipt: typeof verifySignedEvidenceReceiptV2,
): Promise<Finding | null> {
  const expected = source.expected ?? null;
  const refuse = (
    problem: ChainVerifyProblem | ChainReadProblem,
    at: Partial<ChainBreak>,
  ): Finding => finding(ChainStep.receipts, problem, at);
  for (const [offset, one] of verified.entries()) {
    const segment = first + offset + 1;
    const read = await source.receipt(first + offset);
    if (!read.ok) return refuse(read.problem, { segment });
    const receipt = read.value;
    if (!isSignedEvidenceReceiptV2(receipt)) return refuse("receipt_malformed", { segment });
    // A receipt of another package or domain is no receipt of this work, however well it is signed.
    const binding = expected === null ? null : receiptBindingMismatch(receipt.payload, expected);
    if (binding !== null) return refuse("receipt_segment_mismatch", { segment, detail: binding });
    const verification = await verifyReceipt(
      receipt,
      {
        documentId: one.segment.documentId,
        // A receipt names its commit; the record holds nothing else to compare them with.
        clientTransactionId: receipt.payload.clientTransactionId,
        revision: receipt.payload.revision,
        evidenceDomainId:
          expected?.evidenceDomainId ?? seam.receipt?.domainId ?? receipt.payload.evidenceDomainId,
      },
      source.keys,
    );
    if (!verification.ok) {
      return refuse("receipt_refused", { segment, detail: verification.reason });
    }
    const mismatch = receiptSegmentMismatch(receipt, one, seam.receipt, expected);
    if (mismatch !== null) return refuse("receipt_segment_mismatch", { segment, detail: mismatch });
    seam.keyIds.push(receipt.signature.keyId);
    seam.digests.set(receipt.payload.receiptId, receipt.payloadDigestSha256);
    seam.receipt = {
      hash: one.sha256,
      receiptId: receipt.payload.receiptId,
      packageId: receipt.payload.evidencePackageId,
      domainId: receipt.payload.evidenceDomainId,
    };
  }
  return null;
}

/** The replayer of the work and its starting document, tied to the first segment. */
async function startReplay(
  source: ChainPartsSource,
  replayers: ChainStepReplayers,
  first: EvidenceSegment | undefined,
): Promise<
  | { ok: true; chosen: Replay; format: string | null; initial: JcsJsonValue }
  | { ok: false; finding: Finding }
> {
  const refuse = (
    problem: ChainVerifyProblem | ChainReadProblem,
    at: Partial<ChainBreak> | null = null,
  ) => ({ ok: false as const, finding: finding(ChainStep.replay, problem, at) });
  const given = await source.initialDocument();
  if (!given.ok) return refuse(given.problem);
  const chosen = replayerFor(
    replayers,
    first?.captureContext.transactionFormat ?? EDIT_STEP_FORMAT_V1,
    documentVersionOf(first, given.value?.document),
  );
  if (chosen === null) return refuse("unsupported_format", { segment: 1 });
  const initial =
    given.value === null ? (JSON.parse(chosen.revisionZero) as JcsJsonValue) : given.value.document;
  if (first === undefined) return { ok: true, chosen, format: null, initial };
  const start = await chosen.start(initial, first);
  if (!start.ok) return refuse("invalid_document");
  if (start.discontinuity !== null) {
    return refuse("record_break", { segment: 1, sequence: first.sequenceFrom });
  }
  return { ok: true, chosen, format: first.captureContext.transactionFormat, initial };
}

/**
 * 3. Replay from the starting document, or from the document the part before
 * ended with; the replayer checks every removed range (B-12) and that the
 * document it starts from is the one the first segment of the part names.
 */
async function checkReplay(
  source: ChainPartsSource,
  replayers: ChainStepReplayers,
  seam: ChainSeam,
  first: number,
  verified: readonly VerifiedEvidencePayloadV2[],
): Promise<Finding | null> {
  const segments = verified.map((one) => one.segment);
  const start =
    seam.replay === null
      ? await startReplay(source, replayers, segments[0])
      : {
          ok: true as const,
          chosen: seam.replay.chosen,
          format: seam.replay.format,
          initial: JSON.parse(seam.replay.canonical) as JcsJsonValue,
        };
  if (!start.ok) return start.finding;
  const replay = await start.chosen.replay(start.initial, segments);
  if (!replay.ok) {
    return finding(ChainStep.replay, replay.reason, {
      segment: replay.segmentIndex === null ? null : first + replay.segmentIndex + 1,
      sequence: replay.sequence,
    });
  }
  seam.replay = {
    chosen: start.chosen,
    format: start.format,
    canonical: replay.canonicalDocument,
    sha256: replay.documentSha256,
  };
  return null;
}

const emptySeam = (): ChainSeam => ({
  position: null,
  receipt: null,
  replay: null,
  finding: null,
  keyIds: [],
  digests: new Map(),
});

/** Checks the parts from `seam` on; what it finds and where it ends stays in `seam`. */
async function checkParts(
  source: ChainPartsSource,
  seam: ChainSeam,
  replayers: ChainStepReplayers,
  verifyReceipt: typeof verifySignedEvidenceReceiptV2,
): Promise<void> {
  assertEvidenceChainHeadV2(source.head);
  // Both counts are known before the first part, so no receipt is read in vain.
  if (source.segmentCount !== (source.head?.segmentCount ?? 0)) {
    seam.finding = finding(ChainStep.head, "head_mismatch", {});
  } else if (source.receiptCount !== source.segmentCount) {
    seam.finding = finding(ChainStep.receiptCount, "receipt_count_mismatch");
  }

  const check = async (part: readonly Uint8Array[]): Promise<void> => {
    const first = seam.position?.segmentCount ?? 0;
    const verified = await checkLinks(source, seam, part);
    if (open(seam, ChainStep.receipts)) {
      seam.finding =
        (await checkReceipts(source, seam, first, verified, verifyReceipt)) ?? seam.finding;
    }
    if (open(seam, ChainStep.replay)) {
      seam.finding = await checkReplay(source, replayers, seam, first, verified);
    }
  };
  for await (const part of source.parts) {
    if (part.length > 0) await check(part);
    if (seam.finding?.step === ChainStep.links) break;
  }
  // A record without segments still has a starting document to read.
  if (seam.position === null && seam.finding === null) await check([]);
  // Fewer segments than the source said it holds.
  checkHead(source, seam);
}

const summaryOf = (seam: ChainSeam): ChainVerifySummary => ({
  segments: seam.position?.segmentCount ?? 0,
  headSegmentHash: seam.position?.segmentHash ?? null,
  receipts: seam.keyIds.length,
  receiptKeyIds: seam.keyIds,
  transactionFormat: seam.replay!.format,
  finalDocumentSha256: seam.replay!.sha256,
});

/**
 * Checks one work's chain: segments, receipts, replay. Never throws for input
 * it is given. With `source.expected`, every receipt must name that package
 * and domain; without it, the first receipt sets them for the rest. A receipt
 * is checked in full unless the caller brings `verifyReceipt`: only the nightly
 * job does (../receipt-run), the offline check never.
 *
 * The answer is the one of a single pass, wherever the parts are cut. A break
 * in the links between segments ends the check; after any other break the
 * later parts are checked only for the steps before it.
 */
export async function verifyEvidenceChainInParts(
  source: ChainPartsSource,
  replayers: ChainStepReplayers,
  verifyReceipt: typeof verifySignedEvidenceReceiptV2 = verifySignedEvidenceReceiptV2,
): Promise<ChainVerifyResult> {
  const seam = emptySeam();
  await checkParts(source, seam, replayers, verifyReceipt);
  if (seam.finding !== null) {
    return { ok: false, problem: seam.finding.problem, at: seam.finding.at };
  }
  return {
    ok: true,
    summary: summaryOf(seam),
    digests: seam.digests,
  };
}

/** The same check of a chain whose segments are all in memory: one part. */
export function verifyEvidenceChainSource(
  source: ChainSource,
  replayers: ChainStepReplayers,
  verifyReceipt?: typeof verifySignedEvidenceReceiptV2,
): Promise<ChainVerifyResult> {
  return verifyEvidenceChainInParts(
    { ...source, segmentCount: source.segments.length, parts: [source.segments] },
    replayers,
    verifyReceipt,
  );
}

/**
 * The seam before a part, rebuilt from what is stored: the segment it follows,
 * its receipt and the saved document. Its own predecessors were checked with
 * the part it ends, so its links back are taken as it states them.
 */
async function seamAt(
  source: ChainPartsSource,
  start: ChainPartStart,
  replayers: ChainStepReplayers,
  verifyReceipt: typeof verifySignedEvidenceReceiptV2,
): Promise<ChainSeam | "start_document_invalid"> {
  const seam = emptySeam();
  const at = { segment: start.position };
  const payload = await verifyCanonicalEvidencePayloadV2(start.segment);
  if (!payload.ok) {
    seam.finding = finding(
      ChainStep.links,
      payload.reason === "too_large" ? "too_large" : "invalid_segment",
      at,
    );
    return seam;
  }
  const { segment, sha256 } = payload;
  if (sha256 !== start.segmentHash) {
    // The next segment names the one that was there, as a single pass finds.
    seam.finding = finding(ChainStep.links, "predecessor_mismatch", {
      segment: start.position + 1,
    });
    return seam;
  }
  seam.position = {
    segmentHash: sha256,
    segmentCount: start.position,
    documentId: segment.documentId,
    sequenceTo: segment.sequenceTo,
    finalDocumentHash: segment.finalDocumentHash,
  };
  if (isSignedEvidenceReceiptV2(start.receipt)) {
    const stated = start.receipt.payload;
    seam.receipt = {
      hash: stated.predecessorSegmentHash,
      receiptId: stated.previousReceiptId,
      packageId: stated.evidencePackageId,
      domainId: stated.evidenceDomainId,
    };
  }
  seam.finding = await checkReceipts(
    { ...source, receipt: async () => ({ ok: true, value: start.receipt }) },
    seam,
    start.position - 1,
    [payload],
    verifyReceipt,
  );
  if (seam.finding !== null) return seam;
  // The receipt before the part is not one of the part's own.
  seam.keyIds.length = 0;
  seam.digests.clear();

  const saved = await savedDocument(start.document);
  if (saved === null || saved.sha256 !== segment.finalDocumentHash) return "start_document_invalid";
  const format = segment.captureContext.transactionFormat;
  const chosen = replayerFor(replayers, format, documentVersionOf(undefined, saved.document));
  if (chosen === null) {
    seam.finding = finding(ChainStep.replay, "unsupported_format", at);
    return seam;
  }
  seam.replay = { chosen, format, canonical: start.document, sha256: saved.sha256 };
  return seam;
}

async function savedDocument(
  text: string,
): Promise<{ document: JcsJsonValue; sha256: string } | null> {
  try {
    const document = JSON.parse(text) as JcsJsonValue;
    const fingerprint = await sha256OfJcs(document);
    return fingerprint.ok ? { document, sha256: fingerprint.value } : null;
  } catch {
    return null;
  }
}

/**
 * Checks one part of a chain on its own, after an earlier check of the parts
 * before it. Together the parts give the answer of a single pass; a break is
 * named by its place in the whole chain. With `source.expected`, as above.
 */
export async function verifyEvidenceChainPart(
  source: ChainPartSource,
  replayers: ChainStepReplayers,
  verifyReceipt: typeof verifySignedEvidenceReceiptV2 = verifySignedEvidenceReceiptV2,
): Promise<ChainPartResult> {
  const { start, segments, endSegmentHash } = source;
  const before = start?.position ?? 0;
  const segmentCount = before + segments.length;
  const whole: ChainPartsSource = {
    ...source,
    parts: [segments],
    segmentCount,
    receiptCount: before + source.receiptCount,
    head: endSegmentHash === null ? null : { segmentHash: endSegmentHash, segmentCount },
    receipt: (index) => source.receipt(index - before),
  };
  const seam = start === null ? emptySeam() : await seamAt(whole, start, replayers, verifyReceipt);
  if (seam === "start_document_invalid") return { ok: false, problem: seam, at: null };
  if (seam.finding === null) await checkParts(whole, seam, replayers, verifyReceipt);
  if (seam.finding !== null) {
    return { ok: false, problem: seam.finding.problem, at: seam.finding.at };
  }
  return {
    ok: true,
    summary: summaryOf(seam),
    document: seam.replay!.canonical,
    lastReceiptDigest: [...seam.digests.values()].at(-1) ?? null,
  };
}
