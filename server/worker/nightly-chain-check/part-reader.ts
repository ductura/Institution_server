// The ports of the nightly check by parts (IP-17) over the worker's own reads:
// the database (server/database/worker-nightly-chain), the domain's receipt
// keys and the storage of the institution the package names.
//
// A part is read with the segment before it (its seam) and the document saved
// where it starts, so the check ties it to the part verified before. As for a
// whole chain, it holds the segments up to the first one whose receipt still
// waits for the signer; the rest are only counted. Its end is compared with
// the head the package recorded when the part reaches the end of the chain and
// nothing in it waits, otherwise with its own last confirmed segment.
//
// The outcomes are those of the whole-chain reader (chain-reader.ts): what says
// something about the record is handed over for the check to judge, and what
// could not be read is `unavailable` with a closed reason. A part without a
// saved document to start from is `start_unavailable`: nothing about the record.
import type { WorkerChainPartStore } from "../../database/index.ts";
import type {
  NightlyNextPartsReader,
  NightlyPartCheckDeps,
  NightlyPartReader,
  NightlyReceiptMismatch,
} from "../../evidence/index.ts";
import {
  bindingOf,
  initialDocumentOf,
  MAX_NIGHTLY_CHAIN_BYTES,
  type NightlyChainReaderDeps,
  type NightlyKeysRead,
} from "./chain-reader.ts";
import { createStoredSegments } from "./stored-segments.ts";

export type NightlyPartReaderDeps = Omit<NightlyChainReaderDeps, "source"> & {
  readonly store: WorkerChainPartStore;
};

const unavailable = (reason: string) => ({ status: "unavailable", reason }) as const;

export function createNightlyPartReader(
  deps: NightlyPartReaderDeps,
): Pick<NightlyPartCheckDeps, "listNext" | "readPart" | "recordPart" | "saveStart"> {
  const { store } = deps;
  const readStored = createStoredSegments({
    payloads: deps.payloads,
    maxBytes: deps.maxBytes ?? MAX_NIGHTLY_CHAIN_BYTES,
    now: deps.now ?? Date.now,
  });

  const listNext: NightlyNextPartsReader = async (after, limit) => {
    const read = await store.listNext(after, limit);
    // The job turns a throw into its closed code (works_unavailable); no reason leaves here.
    if (read.status !== "found") throw new Error("works_unavailable");
    return read.works;
  };

  const readPart: NightlyPartReader = async (evidencePackageId, from, atMost, signal) => {
    const read = await store.readPart(evidencePackageId, from, atMost);
    if (read.status === "none") return { status: "not_found" };
    if (read.status !== "found") return unavailable(`database_${read.reason}`);
    const { institutionId, headSegmentHash, seam, segments, reachesEnd, ...documents } = read.part;
    if (seam !== null && documents.startDocument === null) return unavailable("start_unavailable");

    const waiting = segments.findIndex((segment) => segment.receipt === null);
    const confirmed = waiting === -1 ? segments : segments.slice(0, waiting);
    const pendingSegments = segments.length - confirmed.length;
    const checked = seam === null ? confirmed : [seam, ...confirmed];
    let receiptMismatch: NightlyReceiptMismatch | null = null;
    for (const segment of checked) {
      const detail =
        segment.receiptMismatch ??
        bindingOf(segment.receipt, evidencePackageId, deps.evidenceDomainId);
      if (detail !== null) {
        receiptMismatch = { segment: segment.position, detail };
        break;
      }
    }

    const stored = await readStored(
      { institutionId, evidencePackageId },
      checked.map((segment) => segment.segmentHash),
      signal,
    );
    if (stored.status !== "read") return stored;
    let keys: NightlyKeysRead;
    try {
      keys = await deps.readKeys();
    } catch {
      return unavailable("keys_unavailable");
    }
    if (keys?.status !== "ok") return unavailable("keys_unavailable");

    const last = confirmed.at(-1);
    const end = last ?? seam;
    return {
      status: "found",
      part: {
        start:
          seam === null
            ? null
            : {
                position: seam.position,
                segment: stored.segments[0]!,
                segmentHash: seam.segmentHash,
                receipt: seam.receipt,
                document: documents.startDocument!,
              },
        segments: seam === null ? stored.segments : stored.segments.slice(1),
        receipts: confirmed.map((segment) => segment.receipt),
        endSegmentHash:
          reachesEnd && pendingSegments === 0 ? headSegmentHash : (end?.segmentHash ?? null),
        // As for a whole chain: with nothing confirmed there is nothing to replay.
        initialDocument:
          seam !== null || last === undefined ? null : initialDocumentOf(documents.initialDocument),
        keys: keys.keys,
        last:
          last === undefined
            ? null
            : {
                position: last.position,
                sequence: last.sequenceFrom,
                segmentHash: last.segmentHash,
              },
        reachesEnd,
        pendingSegments,
        receiptMismatch,
      },
    };
  };

  return {
    listNext,
    readPart,
    recordPart: async (record) => (await store.recordPart(record)).status,
    saveStart: async (evidencePackageId, position, segmentHash, document) =>
      (await store.saveStart(evidencePackageId, position, segmentHash, document)).status,
  };
}
