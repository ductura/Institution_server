// The stored bytes of a work's segments, as both readers of the nightly check
// ask for them: from the storage of the institution the package names, a few
// ahead and in order. A segment the storage says it does not hold comes back
// as no bytes, for the check to report; what could not be read is a closed
// reason. After an object that could not be read, the same storage is asked
// for one that cannot exist: an answer means the failure is that object's,
// none means the storage's, and then it is left alone for a while.
import { orderedReads } from "../../evidence/index.ts";
import type { InstitutionEvidencePayloadReader } from "../../external/storage/index.ts";

/** A segment hash nothing is stored under: asking for it shows whether the storage answers. */
const NO_SEGMENT_HASH = "0".repeat(64);
/** After a storage did not answer, its works are not asked of it again for this long. */
export const STORAGE_RECHECK_MS = 60_000;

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

export type StoredSegmentsWork = {
  readonly institutionId: string;
  readonly evidencePackageId: string;
};

export type StoredSegmentsRead =
  | { readonly status: "read"; readonly segments: readonly Uint8Array[] }
  | { readonly status: "unavailable"; readonly reason: string };

export type StoredSegments = (
  work: StoredSegmentsWork,
  hashes: readonly string[],
  signal: AbortSignal,
) => Promise<StoredSegmentsRead>;

const unavailable = (reason: string) => ({ status: "unavailable", reason }) as const;

export function createStoredSegments(deps: {
  readonly payloads: InstitutionEvidencePayloadReader;
  /** The most bytes one read may hold. */
  readonly maxBytes: number;
  readonly now: () => number;
}): StoredSegments {
  const { payloads, maxBytes, now } = deps;
  /** The institutions whose storage did not answer, with the time it is asked again. */
  const silentUntil = new Map<string, number>();

  /** The reason of an object not read: the object's own when the storage answers for another. */
  const storageFailure = async (work: StoredSegmentsWork): Promise<StoredSegmentsRead> => {
    try {
      const probe = await payloads.readImmutable({
        institutionId: work.institutionId,
        evidencePackageId: work.evidencePackageId,
        segmentHash: NO_SEGMENT_HASH,
      });
      if (probe?.status === "not_found" || probe?.status === "found")
        return unavailable("storage_unavailable");
    } catch {
      // No answer, as below.
    }
    silentUntil.set(work.institutionId, now() + STORAGE_RECHECK_MS);
    return unavailable("storage_not_answering");
  };

  return async (work, hashes, signal) => {
    const { institutionId, evidencePackageId } = work;
    if (hashes.length > 0 && now() < (silentUntil.get(institutionId) ?? 0))
      return unavailable("storage_not_answering");
    const segments: Uint8Array[] = [];
    let total = 0;
    const take = orderedReads({
      to: hashes.length,
      read: (index) =>
        payloads.readImmutable({
          institutionId,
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
        return storageFailure(work);
      }
      if (stored?.status === "not_found") {
        // The institution's storage holds no object under the recorded hash: a break of this work.
        segments.push(new Uint8Array(0));
        continue;
      }
      if (stored?.status !== "found")
        return OBJECT_FAULTS.has(stored?.reason)
          ? unavailable("storage_object_invalid")
          : storageFailure(work);
      if (!(stored.bytes instanceof Uint8Array)) return unavailable("storage_object_invalid");
      total += stored.bytes.byteLength;
      if (total > maxBytes) return unavailable("too_large");
      segments.push(stored.bytes);
    }
    return { status: "read", segments };
  };
}
