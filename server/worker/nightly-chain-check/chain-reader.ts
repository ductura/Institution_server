// SRV-DNEVNIK-WORKER-PRAVA: the two ports of the nightly chain check of the
// writing record (server/evidence/nightly-check) over the worker's own reads:
// the database (server/database/worker-nightly-chain, the two read-only
// functions the owner approved on 13 Dec 2026), the domain's receipt keys and
// the institution's evidence storage.
//
// A work's chain is read as the evidence export reads it: up to the last
// segment whose receipt is signed (the last confirmed revision); later
// segments still wait for the signer and are only counted. The head is the
// one the package recorded when every segment is confirmed, otherwise the
// last confirmed segment's. The segment bytes come from the storage of the
// institution the package names, never from anything else. The list asks
// for the checked day and the one before it: the job wants the works that
// took a segment or had a receipt signed on the day, and the database records
// no time of signing, so a segment still waiting for the signer at midnight is
// checked by the next slot.
//
// What says something about the record is passed on, so the check reports it
// as a break of that one work: a segment the institution's storage says it
// does not hold is handed over as no bytes (`invalid_segment` at its place), a
// revision 0 that is no JSON as its text (`invalid_document`). What could not
// be read (a database or storage that does not answer, an object the storage
// refuses to hand over, a work over the export's size) is `unavailable` with a
// closed reason: the job goes on with the other works and reads this one again
// on a later run when the reason may pass. When an object could not be read,
// the reader asks the same institution's storage for an object that cannot
// exist: an answer means the failure is that object's (`storage_unavailable`),
// none means the storage's (`storage_not_answering`). Unread keys and a
// stopped worker are `unavailable` too, but they are no work's own and end the
// run.
// A confirmed receipt that names another package than the one asked for, or
// another domain than the worker's, is handed over with its place
// (`receiptMismatch`): the job raises it as `receipt_segment_mismatch` for that
// work only, never as a receipt of it and never as a failed night.
import type { WorkerNightlyChainSource } from "../../database/index.ts";
import {
  receiptBindingMismatch,
  type NightlyChain,
  type NightlyChainRead,
  type NightlyChainReader,
  type NightlyReceiptMismatch,
  type NightlyWorksReader,
  orderedReads,
} from "../../evidence/index.ts";
import type { InstitutionEvidencePayloadReader } from "../../external/storage/index.ts";

/** How far before the checked day the list looks for segments whose receipt may be signed on it. */
export const SIGNING_LOOKBACK_MS = 86_400_000;

/** The most segment bytes one work may hold here: the evidence export's limit (256 MiB). */
export const MAX_NIGHTLY_CHAIN_BYTES = 256 * 1024 * 1024;

export type NightlyKeysRead =
  | { readonly status: "ok"; readonly keys: NightlyChain["keys"] }
  | { readonly status: "unavailable"; readonly reason: string };

export type NightlyChainReaderDeps = {
  /** The evidence domain the worker serves: every confirmed receipt must name it. */
  readonly evidenceDomainId: string;
  readonly source: Pick<WorkerNightlyChainSource, "listChanged" | "readSignedChain">;
  /** The receipt keys of the worker's domain (readReceiptKeys over the worker's pool). */
  readonly readKeys: () => Promise<NightlyKeysRead>;
  /** The institutions' evidence storage. */
  readonly payloads: InstitutionEvidencePayloadReader;
  /** Bytes one work may hold; tests use a small one. */
  readonly maxBytes?: number;
  readonly now?: () => number;
};

/** A segment hash nothing is stored under: asking for it shows whether the storage answers. */
const NO_SEGMENT_HASH = "0".repeat(64);
/** After a storage did not answer, its works are not asked of it again for this long. */
export const STORAGE_RECHECK_MS = 60_000;

type StartingDocument = NonNullable<NightlyChain["initialDocument"]>["document"];

/**
 * The storage's answers about one object: it is there, but not as recorded, or
 * the request for it is refused before it is sent. Every other `unavailable`
 * may be an outage.
 */
const OBJECT_FAULTS: ReadonlySet<string> = new Set([
  "storage_object_corrupt",
  "storage_object_too_large",
  "storage_get_encoded",
  "storage_request_invalid",
]);

const unavailable = (reason: string): NightlyChainRead => ({ status: "unavailable", reason });

/** The starting document, boxed; a text that is no JSON stays a text, for the check to refuse. */
function initialDocumentOf(text: string | null): NightlyChain["initialDocument"] {
  if (text === null) return null;
  try {
    return { document: JSON.parse(text) as StartingDocument };
  } catch {
    return { document: text };
  }
}

/** The field binding a receipt elsewhere than to the package asked for and the worker's domain. */
function bindingOf(
  receipt: unknown,
  evidencePackageId: string,
  evidenceDomainId: string,
): NightlyReceiptMismatch["detail"] | null {
  const payload =
    typeof receipt === "object" && receipt !== null
      ? (receipt as { payload?: unknown }).payload
      : undefined;
  // A receipt with no payload object is not judged here: the check reports it as malformed.
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  return receiptBindingMismatch(payload, { evidencePackageId, evidenceDomainId });
}

/** The list and chain ports of the nightly check. */
export function createNightlyChainReader(deps: NightlyChainReaderDeps): {
  readonly listWorks: NightlyWorksReader;
  readonly readChain: NightlyChainReader;
} {
  const maxBytes = deps.maxBytes ?? MAX_NIGHTLY_CHAIN_BYTES;
  const now = deps.now ?? Date.now;
  /** The institutions whose storage did not answer, with the time it is asked again. */
  const silentUntil = new Map<string, number>();

  /** The reason of an object not read: the object's own when the storage answers for another. */
  const storageFailure = async (
    institutionId: string,
    evidencePackageId: string,
  ): Promise<NightlyChainRead> => {
    try {
      const probe = await deps.payloads.readImmutable({
        institutionId,
        evidencePackageId,
        segmentHash: NO_SEGMENT_HASH,
      });
      if (probe?.status === "not_found" || probe?.status === "found")
        return unavailable("storage_unavailable");
    } catch {
      // No answer, as below.
    }
    silentUntil.set(institutionId, now() + STORAGE_RECHECK_MS);
    return unavailable("storage_not_answering");
  };

  const listWorks: NightlyWorksReader = async (from, to, after, limit) => {
    // No time of signing is recorded for a receipt, so "took a segment or had a receipt
    // signed in [from, to)" is read as "took a segment in [from - 1 day, to)": a segment
    // still waiting for the signer at midnight is checked by the next slot.
    const read = await deps.source.listChanged(
      new Date(from.getTime() - SIGNING_LOOKBACK_MS),
      to,
      after,
      limit,
    );
    // The job turns a throw into its closed code (works_unavailable); no reason leaves here.
    if (read.status !== "found") throw new Error("works_unavailable");
    return read.ids;
  };

  const readChain: NightlyChainReader = async (evidencePackageId, signal) => {
    const read = await deps.source.readSignedChain(evidencePackageId);
    if (read.status === "none") return { status: "not_found" };
    if (read.status !== "found") return unavailable(`database_${read.reason}`);
    const { chain } = read;

    // The last confirmed revision: the chain up to the first segment without a signed receipt.
    const confirmed: (typeof chain.segments)[number][] = [];
    for (const segment of chain.segments) {
      if (segment.receipt === null) break;
      confirmed.push(segment);
    }
    const pendingSegments = chain.segments.length - confirmed.length;
    // Every confirmed receipt must be one of this package and the worker's domain.
    let receiptMismatch: NightlyReceiptMismatch | null = null;
    for (const [index, segment] of confirmed.entries()) {
      const detail =
        segment.receiptMismatch ??
        bindingOf(segment.receipt, evidencePackageId, deps.evidenceDomainId);
      if (detail !== null) {
        receiptMismatch = { segment: index + 1, detail };
        break;
      }
    }
    const last = confirmed.at(-1);
    const head =
      last === undefined
        ? null
        : pendingSegments === 0
          ? { segmentHash: chain.headSegmentHash, segmentCount: chain.segments.length }
          : { segmentHash: last.segmentHash, segmentCount: confirmed.length };

    if (confirmed.length > 0 && now() < (silentUntil.get(chain.institutionId) ?? 0))
      return unavailable("storage_not_answering");
    const segments: Uint8Array[] = [];
    let total = 0;
    const hashes = confirmed.map((segment) => segment.segmentHash);
    const take = orderedReads({
      to: hashes.length,
      read: (index) =>
        deps.payloads.readImmutable({
          institutionId: chain.institutionId,
          evidencePackageId,
          segmentHash: hashes[index] as string,
        }),
    });
    for (const index of hashes.keys()) {
      if (signal.aborted) return unavailable("aborted");
      let stored: Awaited<ReturnType<InstitutionEvidencePayloadReader["readImmutable"]>>;
      try {
        stored = await take(index);
      } catch {
        return storageFailure(chain.institutionId, evidencePackageId);
      }
      if (stored?.status === "not_found") {
        // The institution's storage holds no object under the recorded hash: a break of this work.
        segments.push(new Uint8Array(0));
        continue;
      }
      if (stored?.status !== "found")
        return OBJECT_FAULTS.has(stored?.reason)
          ? unavailable("storage_object_invalid")
          : storageFailure(chain.institutionId, evidencePackageId);
      if (!(stored.bytes instanceof Uint8Array)) return unavailable("storage_object_invalid");
      total += stored.bytes.byteLength;
      if (total > maxBytes) return unavailable("too_large");
      segments.push(stored.bytes);
    }

    let keys: NightlyKeysRead;
    try {
      keys = await deps.readKeys();
    } catch {
      return unavailable("keys_unavailable");
    }
    if (keys?.status !== "ok") return unavailable("keys_unavailable");

    return {
      status: "found",
      chain: {
        segments,
        receipts: confirmed.map((segment) => segment.receipt),
        head,
        // Nothing confirmed is nothing to replay: the starting document is not handed over, so a
        // work of a later document version whose first receipt still waits reads as empty, never
        // as a document the default (v1) reader cannot load.
        initialDocument: last === undefined ? null : initialDocumentOf(chain.initialDocument),
        keys: keys.keys,
        pendingSegments,
        receiptMismatch,
      },
    };
  };

  return { listWorks, readChain };
}
