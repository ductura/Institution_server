// SRV-DNEVNIK-WORKER-PRAVA: the worker's reads for the nightly chain check of
// the writing record (server/evidence/nightly-check), over the pool of the
// worker's own login (a member of ductus_worker only) and the two read-only
// functions of migration 20261223610000:
//
// * app.worker_packages_with_segments_between: the packages of the worker's
//   domain that accepted a segment in a window, by id in byte order;
// * app.worker_package_signed_chain: one package's accepted segments in chain
//   order with the first signed receipt of each, its head, its institution
//   and its verified revision 0.
//
// The evidence domain is the worker's configuration, never a request field.
// A row of another shape, a chain out of order or two snapshots in one read
// make the read `unavailable`, never a partial answer, and no fault carries
// driver text, which can hold an id. What a receipt says is not judged here:
// a receipt whose text is not a canonical v2 payload comes back as it is
// stored (the raw text), so the chain check reports it as `receipt_malformed`
// for that work instead of the read failing for every work of the night.
// A canonical v2 receipt that names another package than the one asked for,
// or another domain than the worker's, is no receipt of this work: it comes
// back as it is with the field that differs (`receiptMismatch`), so the chain
// check raises `receipt_segment_mismatch` for that work, not a failed night.
import type { Pool } from "pg";

import {
  canonicalizeJcs,
  digestEvidenceReceiptPayloadV2,
  isEvidenceDomainId,
  isEvidenceReceiptPayloadV2,
} from "../../domain/index.ts";

export type WorkerNightlyChainFault = "invalid_request" | "invalid_row" | "source_failed";

/** One accepted segment and the first signed receipt v2 of it, as the chain check takes it. */
export type WorkerSignedSegment = {
  readonly segmentHash: string;
  /**
   * The signed receipt as parsed JSON (`{ payload, payloadDigestSha256,
   * signature }` for a canonical v2 payload, the stored text in `payload`
   * otherwise), or null while no receipt of the segment is signed.
   */
  readonly receipt: unknown;
  /**
   * The field of a canonical v2 receipt that names another package than the
   * one read or another domain than the worker's; null otherwise.
   */
  readonly receiptMismatch: ReceiptMismatchField | null;
};

/** The two fields that bind a receipt to the package and domain it was read for. */
export type ReceiptMismatchField = "evidencePackageId" | "evidenceDomainId";

export type WorkerSignedChain = {
  /** The institution of the package: the storage its segment bytes are read from. */
  readonly institutionId: string;
  /** The head the package recorded: the hash of its newest accepted segment. */
  readonly headSegmentHash: string;
  /** The exact text of revision 0, or null when the database holds none. */
  readonly initialDocument: string | null;
  readonly segments: readonly WorkerSignedSegment[];
};

export type WorkerChangedPackagesRead =
  | { readonly status: "found"; readonly ids: readonly string[] }
  | { readonly status: "unavailable"; readonly reason: WorkerNightlyChainFault };

export type WorkerSignedChainRead =
  | { readonly status: "found"; readonly chain: WorkerSignedChain }
  /** An unknown package, one of another domain and one with no segment read the same. */
  | { readonly status: "none" }
  | { readonly status: "unavailable"; readonly reason: WorkerNightlyChainFault };

export type WorkerNightlyChainSource = {
  /** Packages that accepted a segment in [from, to), after `after` (null: from the first), at most `limit`. */
  listChanged(
    from: Date,
    to: Date,
    after: string | null,
    limit: number,
  ): Promise<WorkerChangedPackagesRead>;
  readSignedChain(evidencePackageId: string): Promise<WorkerSignedChainRead>;
};

/** The most packages one page lists (the function refuses more). */
export const MAX_CHANGED_PACKAGES_PER_READ = 500;
/** The longest window one read covers (the function refuses more): two days. */
export const MAX_CHANGED_WINDOW_MS = 2 * 86_400_000;
/** A chain longer than this is not read whole (as the reconstruction worker reads one). */
export const MAX_SIGNED_CHAIN_SEGMENTS = 20_000;

// The columns come back under camelCase aliases, so no snake_case name
// reaches this code (CODE_STYLE 9).
const CHANGED_SQL =
  'SELECT evidence_package_id AS "evidencePackageId"' +
  " FROM app.worker_packages_with_segments_between($1::uuid, $2::timestamptz, $3::timestamptz, $4::text, $5::integer)";
const CHAIN_SQL =
  'SELECT chain_position::text AS "position", institution_id::text AS "institutionId",' +
  ' segment_hash AS "segmentHash", head_segment_hash AS "headSegmentHash",' +
  ' receipt_payload AS "receiptPayload", receipt_signature AS "receiptSignature",' +
  // The text belongs to the chain, not to a segment: only the first row carries it.
  ' CASE WHEN chain_position = 1 THEN initial_document END AS "initialDocument"' +
  " FROM app.worker_package_signed_chain($1::uuid, $2::text)";
const CHAIN_COLUMNS = [
  "position",
  "institutionId",
  "segmentHash",
  "headSegmentHash",
  "receiptPayload",
  "receiptSignature",
  "initialDocument",
] as const;

const PACKAGE_ID = /^[a-z0-9][a-z0-9_-]{0,127}$/u;
const SHA256_HEX = /^[0-9a-f]{64}$/u;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export const unavailable = (reason: WorkerNightlyChainFault) =>
  ({ status: "unavailable", reason }) as const;
export const isPackageId = (value: unknown): value is string =>
  typeof value === "string" && PACKAGE_ID.test(value);
export const isHash = (value: unknown): value is string =>
  typeof value === "string" && SHA256_HEX.test(value);
export const exactKeys = (row: unknown, keys: readonly string[]): row is Record<string, unknown> =>
  typeof row === "object" &&
  row !== null &&
  !Array.isArray(row) &&
  Object.keys(row).length === keys.length &&
  keys.every((key) => Object.hasOwn(row, key));
export const validDate = (value: unknown): value is Date =>
  value instanceof Date && Number.isFinite(value.getTime());

export type ReadReceipt = { receipt: unknown; receiptMismatch: ReceiptMismatchField | null };

/**
 * The signed receipt v2 as the chain check reads it from a file (payload, its
 * digest and the signature), and the field binding it elsewhere than to
 * `expected`.
 */
export async function receiptOf(
  payloadText: string,
  signature: unknown,
  expected: { readonly evidencePackageId: string; readonly evidenceDomainId: string },
): Promise<ReadReceipt> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadText);
  } catch {
    return { receipt: { payload: payloadText, signature }, receiptMismatch: null };
  }
  // Only a payload stored as its own canonical text is the one that was signed.
  if (!isEvidenceReceiptPayloadV2(parsed) || canonicalizeJcs(parsed) !== payloadText)
    return { receipt: { payload: payloadText, signature }, receiptMismatch: null };
  const digest = (await digestEvidenceReceiptPayloadV2(parsed)).sha256;
  const receiptMismatch: ReceiptMismatchField | null =
    parsed.evidencePackageId !== expected.evidencePackageId
      ? "evidencePackageId"
      : parsed.evidenceDomainId !== expected.evidenceDomainId
        ? "evidenceDomainId"
        : null;
  return { receipt: { payload: parsed, payloadDigestSha256: digest, signature }, receiptMismatch };
}

/** The reads over the worker's pool for the evidence domain it serves. */
export function createWorkerNightlyChainSource(options: {
  readonly db: Pick<Pool, "query">;
  readonly evidenceDomainId: string;
}): WorkerNightlyChainSource {
  const { db, evidenceDomainId } = options;

  return {
    async listChanged(from, to, after, limit): Promise<WorkerChangedPackagesRead> {
      if (
        !isEvidenceDomainId(evidenceDomainId) ||
        !validDate(from) ||
        !validDate(to) ||
        to.getTime() <= from.getTime() ||
        to.getTime() - from.getTime() > MAX_CHANGED_WINDOW_MS ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > MAX_CHANGED_PACKAGES_PER_READ ||
        (after !== null && !isPackageId(after))
      ) {
        return unavailable("invalid_request");
      }
      let rows: unknown;
      try {
        rows = (
          await db.query(CHANGED_SQL, [
            evidenceDomainId,
            from.toISOString(),
            to.toISOString(),
            after,
            limit,
          ])
        )?.rows;
      } catch {
        return unavailable("source_failed");
      }
      if (!Array.isArray(rows) || rows.length > limit) return unavailable("invalid_row");
      const ids: string[] = [];
      let previous = after;
      for (const row of rows) {
        if (!exactKeys(row, ["evidencePackageId"])) return unavailable("invalid_row");
        const id = row.evidencePackageId;
        // Ascending ids after the cursor, in the byte order of the job, so a page always moves forward.
        if (!isPackageId(id) || (previous !== null && id <= previous))
          return unavailable("invalid_row");
        previous = id;
        ids.push(id);
      }
      return { status: "found", ids };
    },

    async readSignedChain(evidencePackageId): Promise<WorkerSignedChainRead> {
      if (!isEvidenceDomainId(evidenceDomainId) || !isPackageId(evidencePackageId))
        return unavailable("invalid_request");
      let rows: unknown;
      try {
        rows = (await db.query(CHAIN_SQL, [evidenceDomainId, evidencePackageId]))?.rows;
      } catch {
        return unavailable("source_failed");
      }
      if (!Array.isArray(rows) || rows.length > MAX_SIGNED_CHAIN_SEGMENTS)
        return unavailable("invalid_row");
      if (rows.length === 0) return { status: "none" };
      const segments: WorkerSignedSegment[] = [];
      let first: Record<string, unknown> | null = null;
      for (const [index, row] of rows.entries()) {
        if (!exactKeys(row, CHAIN_COLUMNS)) return unavailable("invalid_row");
        const signed = row.receiptPayload !== null;
        if (
          row.position !== String(index + 1) ||
          typeof row.institutionId !== "string" ||
          !UUID.test(row.institutionId) ||
          !isHash(row.segmentHash) ||
          !isHash(row.headSegmentHash) ||
          (row.initialDocument !== null && typeof row.initialDocument !== "string") ||
          (signed && typeof row.receiptPayload !== "string") ||
          // A signed receipt always has its signature, and one still waiting has none.
          signed === (row.receiptSignature === null) ||
          // One institution and head on every row and one text on the first: two
          // snapshots are no chain.
          (first !== null &&
            (row.institutionId !== first.institutionId ||
              row.headSegmentHash !== first.headSegmentHash ||
              row.initialDocument !== null))
        ) {
          return unavailable("invalid_row");
        }
        first ??= row;
        const read: ReadReceipt = signed
          ? await receiptOf(row.receiptPayload as string, row.receiptSignature, {
              evidencePackageId,
              evidenceDomainId,
            })
          : { receipt: null, receiptMismatch: null };
        segments.push({ segmentHash: row.segmentHash, ...read });
      }
      const head = first!;
      return {
        status: "found",
        chain: {
          institutionId: head.institutionId as string,
          headSegmentHash: head.headSegmentHash as string,
          initialDocument: head.initialDocument as string | null,
          segments,
        },
      };
    },
  };
}
