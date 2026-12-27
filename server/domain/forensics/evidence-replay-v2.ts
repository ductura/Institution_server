import { sha256WebCrypto } from "./crypto.ts";
import { findEvidenceBreakV2, type EvidenceChainDiscontinuityV2 } from "./evidence-chain-v2.ts";
import type { EvidenceEvent, EvidenceSegment } from "./evidence-segment-v2.ts";
import { canonicalizeJcs, type JcsJsonValue } from "./jcs.ts";

/**
 * Replay of evidence segments v2 on top of a known document (B-14). Pure: no
 * I/O and no identity. The caller has already verified the segment chain;
 * this module checks that the recorded steps really produce the recorded
 * document hashes.
 */

/**
 * Applies the steps of one transaction format to one document model. The
 * replay below never looks inside a step, so the editor's own step code can
 * sit behind this interface (ProseMirror in Node, B-12).
 */
export type EvidenceStepReplayerV2<TDocument> = {
  /** The `captureContext.transactionFormat` this replayer understands. */
  readonly transactionFormat: string;
  /** Reads a canonical document; throws if it is not a valid one. */
  load(canonical: JcsJsonValue): TDocument;
  /** Applies every step of the event exactly, or throws. Never guesses. */
  apply(document: TDocument, event: EvidenceEvent): TDocument;
  /**
   * `apply` in parts: it yields before every step and every hash, so a caller
   * can stop or pause inside an event. Read to its end it returns what `apply`
   * returns, or throws what it throws. A replayer that counts its work yields
   * it as a number, which depends only on the document and the event.
   */
  applyInParts?(
    document: TDocument,
    event: EvidenceEvent,
  ): Generator<number | void, TDocument, void>;
  /** JSON form whose JCS string is hashed and compared. */
  toCanonical(document: TDocument): JcsJsonValue;
  /**
   * The same answer as `digestCanonicalDocumentV2(toCanonical(document))`, or
   * the same refusal, for a replayer that can give it without reading the
   * whole document again (IP-17 B). `toCanonical` stays the definition.
   */
  digest?(document: TDocument): EvidenceDocumentDigestV2;
};

/** A document's JCS text and its SHA-256; the text may be made when read. */
export type EvidenceDocumentDigestV2 = {
  readonly canonical: string;
  readonly sha256: string;
};

/**
 * A replayer whose `apply` may finish later, such as one that hashes with Web
 * Crypto in the browser (granica 8, #638). The replay awaits it; a rejected
 * promise is a refused event, like a throw. Every synchronous replayer is one.
 */
export type AsyncEvidenceStepReplayerV2<TDocument> = Omit<
  EvidenceStepReplayerV2<TDocument>,
  "apply"
> & {
  /** Applies every step of the event exactly, or throws or rejects. */
  apply(document: TDocument, event: EvidenceEvent): TDocument | Promise<TDocument>;
};

/**
 * Thrown by a replayer's `apply` when an event uses content this replayer
 * does not know, such as a block type added to the format after it was built
 * (F-150; BACKEND 4.1, node set of `ductus-edit-steps-v1`). The replay then
 * reports `unsupported_format` instead of `step_failed`: the record is not
 * shown to be wrong, only unreadable here. It still fails closed.
 */
export class EvidenceContentNotSupportedV2 extends Error {
  // A declared field, not a parameter property: server.ts runs under Node's
  // type stripping, which has no parameter properties (DAN-811).
  readonly kind: string;
  constructor(kind: string) {
    super(`evidence content not supported: ${kind}`);
    this.kind = kind;
    this.name = "EvidenceContentNotSupportedV2";
  }
}

export type EvidenceReplayFailureV2 =
  "unsupported_format" | "invalid_document" | "step_failed" | "document_hash_mismatch";

export type EvidenceReplayResultV2 =
  | { ok: true; canonicalDocument: string; documentSha256: string }
  | {
      ok: false;
      reason: EvidenceReplayFailureV2;
      segmentIndex: number | null;
      /** Event at which the replay stopped; `null` before the first event. */
      sequence: number | null;
    };

/** Document hash of evidence v2: SHA-256 over the RFC 8785 JCS form. */
export async function digestCanonicalDocumentV2(
  canonical: JcsJsonValue,
): Promise<{ canonical: string; sha256: string }> {
  const text = canonicalizeJcs(canonical);
  return { canonical: text, sha256: await sha256WebCrypto(text) };
}

/** Digest of a replayer's document, by its own `digest` where it has one. */
export async function digestReplayedDocumentV2<TDocument>(
  replayer: Pick<AsyncEvidenceStepReplayerV2<TDocument>, "toCanonical" | "digest">,
  document: TDocument,
): Promise<EvidenceDocumentDigestV2> {
  return replayer.digest
    ? replayer.digest(document)
    : await digestCanonicalDocumentV2(replayer.toCanonical(document));
}

/**
 * Break between the starting document and the first segment of a record.
 *
 * The first segment has no predecessor, so the chain check has nothing to
 * compare its first event number and its initial document hash with. Here it
 * continues a virtual start: event 0 and the hash of `initialDocument`. It
 * must therefore begin at event 1 and from that document; anything else is
 * the same kind of break as between two segments, at `index: 0`.
 * `discontinuity` is `null` when the record starts at the start.
 */
export async function findEvidenceStartBreakV2<TDocument>(
  initialDocument: JcsJsonValue,
  first: EvidenceSegment,
  replayer: AsyncEvidenceStepReplayerV2<TDocument>,
): Promise<
  | { ok: true; discontinuity: EvidenceChainDiscontinuityV2 | null }
  | { ok: false; reason: "invalid_document" }
> {
  let startHash: string;
  try {
    const start = replayer.load(initialDocument);
    startHash = (await digestReplayedDocumentV2(replayer, start)).sha256;
  } catch {
    return { ok: false, reason: "invalid_document" };
  }

  return {
    ok: true,
    discontinuity: findEvidenceBreakV2(0, { sequenceTo: 0, finalDocumentHash: startHash }, first),
  };
}

/**
 * Replays `segments` in order from `initialDocument`. The document must hash
 * to each segment's `initialDocumentHash` before its first event and to
 * `afterDocumentHash` after every event. The segment validator already ties
 * every `beforeDocumentHash` to the hash before it, so these two checks cover
 * the whole run. Anything the replayer cannot apply fails closed.
 */
export async function replayEvidenceSegmentsV2<TDocument>(
  initialDocument: JcsJsonValue,
  segments: readonly EvidenceSegment[],
  replayer: AsyncEvidenceStepReplayerV2<TDocument>,
): Promise<EvidenceReplayResultV2> {
  let document: TDocument;
  let current: EvidenceDocumentDigestV2;
  try {
    document = replayer.load(initialDocument);
    current = await digestReplayedDocumentV2(replayer, document);
  } catch {
    return { ok: false, reason: "invalid_document", segmentIndex: null, sequence: null };
  }

  for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex++) {
    const segment = segments[segmentIndex];
    if (segment!.captureContext.transactionFormat !== replayer.transactionFormat) {
      return { ok: false, reason: "unsupported_format", segmentIndex, sequence: null };
    }
    if (segment!.initialDocumentHash !== current.sha256) {
      return { ok: false, reason: "document_hash_mismatch", segmentIndex, sequence: null };
    }
    for (const event of segment!.events) {
      try {
        document = await replayer.apply(document, event);
        current = await digestReplayedDocumentV2(replayer, document);
      } catch (error) {
        const reason =
          error instanceof EvidenceContentNotSupportedV2 ? "unsupported_format" : "step_failed";
        return { ok: false, reason, segmentIndex, sequence: event.sequence };
      }
      if (current.sha256 !== event.afterDocumentHash) {
        return {
          ok: false,
          reason: "document_hash_mismatch",
          segmentIndex,
          sequence: event.sequence,
        };
      }
    }
  }

  return { ok: true, canonicalDocument: current.canonical, documentSha256: current.sha256 };
}
