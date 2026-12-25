// IP-17: the worker's reads and records for the nightly chain check one part
// at a time, over the pool of the worker's own login and the functions of
// migration 20261227930000 (and the stored copies of 20261220370000):
//
// * app.worker_packages_next_chain_part: for every work of the worker's domain
//   the part nobody has checked yet and the checked part that waits longest;
// * app.worker_package_chain_part: one part, after the segment it starts from;
// * app.worker_record_chain_part: what the check of one part found;
// * app.worker_record_reconstruction_checkpoint: the text the next part starts from.
//
// The same rules as the whole read beside it: the domain is configuration, a
// row of another shape or a part out of order makes the read `unavailable`,
// and no fault carries driver text. A record is a reminder of what was read,
// never evidence: the check itself always reads the stored segments.
import type { Pool } from "pg";

import { isEvidenceDomainId } from "../../domain/index.ts";
import {
  exactKeys,
  isHash,
  isPackageId,
  receiptOf,
  unavailable,
  UUID,
  validDate,
  type ReceiptMismatchField,
  type WorkerNightlyChainFault,
} from "./worker-nightly-chain.ts";

/** Where a part starts: after this position, whose segment begins at this event (null: revision 0). */
export type WorkerPartFrom = { readonly position: number; readonly sequence: number | null };

export type WorkerNextPart = {
  readonly evidencePackageId: string;
  /** Where the checked part of the chain ends; `since` is null when the whole chain is checked. */
  readonly tail: WorkerPartFrom & { readonly since: Date | null };
  /** The checked part that waits longest for its next reading; null when no part is checked. */
  readonly again: (WorkerPartFrom & { readonly segments: number; readonly since: Date }) | null;
};

export type WorkerNextPartsRead =
  | { readonly status: "found"; readonly works: readonly WorkerNextPart[] }
  | { readonly status: "unavailable"; readonly reason: WorkerNightlyChainFault };

export type WorkerChainPartSegment = {
  /** The place in the whole chain, from 1. */
  readonly position: number;
  readonly sequenceFrom: number;
  readonly segmentHash: string;
  readonly payloadBytes: number;
  /** Null while the segment has no signed receipt. */
  readonly receipt: unknown;
  readonly receiptMismatch: ReceiptMismatchField | null;
};

export type WorkerChainPart = {
  readonly institutionId: string;
  readonly headSegmentHash: string;
  /** The segment the part starts from; null when it starts at revision 0. */
  readonly seam: WorkerChainPartSegment | null;
  /** The part's own segments, in chain order. */
  readonly segments: readonly WorkerChainPartSegment[];
  /** Whether the chain has no segment after these. */
  readonly reachesEnd: boolean;
  readonly initialDocument: string | null;
  /** The stored text at the seam; null when the part starts at revision 0 or no copy is stored. */
  readonly startDocument: string | null;
};

export type WorkerChainPartRead =
  | { readonly status: "found"; readonly part: WorkerChainPart }
  /** An unknown work, one of another domain and one without the segment the part starts from. */
  | { readonly status: "none" }
  | { readonly status: "unavailable"; readonly reason: WorkerNightlyChainFault };

export type WorkerChainPartRecord = {
  readonly evidencePackageId: string;
  readonly from: WorkerPartFrom;
  readonly to: {
    readonly position: number;
    readonly sequence: number;
    readonly segmentHash: string;
  };
  /** What a whole part proved; null when the part is broken. */
  readonly proof: {
    readonly receiptHash: string;
    readonly documentHash: string;
    readonly keyIds: readonly string[];
  } | null;
};

export type WorkerPartRecordResult =
  | { readonly status: "recorded" | "exists" | "not_found" }
  | { readonly status: "unavailable"; readonly reason: WorkerNightlyChainFault };

export type WorkerPartStartResult =
  | { readonly status: "recorded" | "exists" | "not_found" | "mismatch" }
  | { readonly status: "unavailable"; readonly reason: WorkerNightlyChainFault };

export type WorkerChainPartStore = {
  /** The works with a chain after `after` (null: from the first), by id, at most `limit`. */
  listNext(after: string | null, limit: number): Promise<WorkerNextPartsRead>;
  /**
   * The part after `from`. A part read again gives its `segments` as `atMost`,
   * so it ends where a checked part ended; null for the largest part.
   */
  readPart(
    evidencePackageId: string,
    from: WorkerPartFrom,
    atMost: number | null,
  ): Promise<WorkerChainPartRead>;
  recordPart(record: WorkerChainPartRecord): Promise<WorkerPartRecordResult>;
  /** Stores the text after segment `position`, from which the next part starts. */
  saveStart(
    evidencePackageId: string,
    position: number,
    segmentHash: string,
    document: string,
  ): Promise<WorkerPartStartResult>;
};

/** The most works one page lists (the function refuses more). */
export const MAX_NEXT_PARTS_PER_READ = 500;
/** The most segments of one part. */
export const MAX_PART_SEGMENTS = 10_000;
/** The most payload bytes of one part; one larger segment is a part of its own. */
export const MAX_PART_BYTES = 32 * 1024 * 1024;

const NEXT_SQL =
  'SELECT evidence_package_id AS "evidencePackageId",' +
  ' tail_position::text AS "tailPosition", tail_sequence::text AS "tailSequence",' +
  ' tail_since AS "tailSince", again_position::text AS "againPosition",' +
  ' again_sequence::text AS "againSequence", again_segments AS "againSegments",' +
  ' again_since AS "againSince"' +
  " FROM app.worker_packages_next_chain_part($1::uuid, $2::integer, $3::integer, $4::bigint, $5::text, $6::integer)";
const NEXT_COLUMNS = [
  "evidencePackageId",
  "tailPosition",
  "tailSequence",
  "tailSince",
  "againPosition",
  "againSequence",
  "againSegments",
  "againSince",
] as const;
const PART_SQL =
  'SELECT chain_position::text AS "position", sequence_from::text AS "sequenceFrom",' +
  ' institution_id::text AS "institutionId", segment_hash AS "segmentHash",' +
  ' payload_bytes::text AS "payloadBytes", is_last AS "isLast",' +
  ' head_segment_hash AS "headSegmentHash", receipt_payload AS "receiptPayload",' +
  ' receipt_signature AS "receiptSignature", initial_document AS "initialDocument",' +
  ' start_document AS "startDocument"' +
  " FROM app.worker_package_chain_part($1::uuid, $2::text, $3::bigint, $4::bigint, $5::integer, $6::bigint)";
const PART_COLUMNS = [
  "position",
  "sequenceFrom",
  "institutionId",
  "segmentHash",
  "payloadBytes",
  "isLast",
  "headSegmentHash",
  "receiptPayload",
  "receiptSignature",
  "initialDocument",
  "startDocument",
] as const;
const RECORD_SQL =
  "SELECT app.worker_record_chain_part($1::uuid, $2::text, $3::integer, $4::text, $5::bigint," +
  " $6::bigint, $7::bigint, $8::bigint, $9::text, $10::text, $11::text, $12::text[])" +
  ' AS "outcome"';
const START_SQL =
  "SELECT app.worker_record_reconstruction_checkpoint($1::uuid, $2::text, $3::bigint, $4::text, $5::text)" +
  ' AS "outcome"';

const COUNT = /^(?:0|[1-9][0-9]{0,15})$/u;

/** A bigint column read as text; null for anything but a safe count. */
function count(value: unknown): number | null {
  if (typeof value !== "string" || !COUNT.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isPosition = (value: unknown): value is number => isCount(value) && value > 0;
const textOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === "string";
/** Revision 0 has no segment before it; every later start names one. */
const isFrom = (from: WorkerPartFrom): boolean =>
  isCount(from.position) && (from.position === 0 ? from.sequence === null : isCount(from.sequence));

/** The start of a part as two columns give it; null when they do not fit together. */
function fromOf(position: unknown, sequence: unknown): WorkerPartFrom | null {
  const at = count(position);
  if (at === null) return null;
  const from = { position: at, sequence: sequence === null ? null : count(sequence) };
  // A sequence of another shape reads as null, which only revision 0 may have.
  return isFrom(from) && (sequence === null) === (at === 0) ? from : null;
}

function nextPartOf(row: unknown): WorkerNextPart | null {
  if (!exactKeys(row, NEXT_COLUMNS) || !isPackageId(row["evidencePackageId"])) return null;
  const from = fromOf(row["tailPosition"], row["tailSequence"]);
  const since = row["tailSince"];
  if (from === null || !(since === null || validDate(since))) return null;
  const tail = { ...from, since };
  const evidencePackageId = row["evidencePackageId"];
  if (row["againPosition"] === null) {
    const empty =
      row["againSequence"] === null && row["againSegments"] === null && row["againSince"] === null;
    return empty ? { evidencePackageId, tail, again: null } : null;
  }
  const again = fromOf(row["againPosition"], row["againSequence"]);
  const segments = row["againSegments"];
  const againSince = row["againSince"];
  if (again === null || !isPosition(segments) || !validDate(againSince)) return null;
  return { evidencePackageId, tail, again: { ...again, segments, since: againSince } };
}

export function createWorkerChainPartStore(options: {
  readonly db: Pick<Pool, "query">;
  readonly evidenceDomainId: string;
  /** Raised when the check itself changes, so every work is read again. */
  readonly checkVersion: number;
  /** Smaller parts for the tests; the limits of a part otherwise. */
  readonly maxSegments?: number;
  readonly maxBytes?: number;
}): WorkerChainPartStore {
  const { db, evidenceDomainId, checkVersion } = options;
  const maxSegments = options.maxSegments ?? MAX_PART_SEGMENTS;
  const maxBytes = options.maxBytes ?? MAX_PART_BYTES;

  /** The one word a recording function answers with. */
  const outcomeOf = async <T extends string>(
    sql: string,
    values: readonly unknown[],
    known: readonly T[],
  ) => {
    let rows: unknown;
    try {
      ({ rows } = await db.query(sql, [...values]));
    } catch {
      return unavailable("source_failed");
    }
    if (!Array.isArray(rows) || rows.length !== 1) return unavailable("invalid_row");
    const row: unknown = rows[0];
    if (!exactKeys(row, ["outcome"])) return unavailable("invalid_row");
    const status = known.find((word) => word === row["outcome"]);
    return status === undefined ? unavailable("invalid_row") : ({ status } as const);
  };

  return {
    async listNext(after, limit) {
      if (
        !isEvidenceDomainId(evidenceDomainId) ||
        !(after === null || isPackageId(after)) ||
        !isPosition(limit) ||
        limit > MAX_NEXT_PARTS_PER_READ
      ) {
        return unavailable("invalid_request");
      }
      let rows: unknown;
      try {
        ({ rows } = await db.query(NEXT_SQL, [
          evidenceDomainId,
          checkVersion,
          maxSegments,
          maxBytes,
          after ?? "",
          limit,
        ]));
      } catch {
        return unavailable("source_failed");
      }
      if (!Array.isArray(rows) || rows.length > limit) return unavailable("invalid_row");
      const works: WorkerNextPart[] = [];
      let last = after ?? "";
      for (const row of rows as readonly unknown[]) {
        const work = nextPartOf(row);
        // Ids are ASCII, so this is the byte order of the function.
        if (work === null || work.evidencePackageId <= last) return unavailable("invalid_row");
        last = work.evidencePackageId;
        works.push(work);
      }
      return { status: "found", works };
    },

    async readPart(evidencePackageId, from, atMost) {
      if (
        !isEvidenceDomainId(evidenceDomainId) ||
        !isPackageId(evidencePackageId) ||
        !isFrom(from) ||
        !(atMost === null || (isPosition(atMost) && atMost <= MAX_PART_SEGMENTS))
      ) {
        return unavailable("invalid_request");
      }
      const most = atMost ?? maxSegments;
      let rows: unknown;
      try {
        ({ rows } = await db.query(PART_SQL, [
          evidenceDomainId,
          evidencePackageId,
          from.position,
          from.sequence,
          most,
          maxBytes,
        ]));
      } catch {
        return unavailable("source_failed");
      }
      const seams = from.position === 0 ? 0 : 1;
      if (!Array.isArray(rows) || rows.length > most + seams) {
        return unavailable("invalid_row");
      }
      if (rows.length === 0) return { status: "none" };

      const read: WorkerChainPartSegment[] = [];
      let first: Omit<WorkerChainPart, "seam" | "segments" | "reachesEnd"> | null = null;
      let reachesEnd = false;
      for (const [index, row] of (rows as readonly unknown[]).entries()) {
        if (!exactKeys(row, PART_COLUMNS) || reachesEnd) return unavailable("invalid_row");
        const position = count(row["position"]);
        const sequenceFrom = count(row["sequenceFrom"]);
        const payloadBytes = count(row["payloadBytes"]);
        const { institutionId, segmentHash, headSegmentHash, isLast } = row;
        const { receiptPayload, receiptSignature, initialDocument, startDocument } = row;
        if (
          position !== from.position + 1 - seams + index ||
          sequenceFrom === null ||
          sequenceFrom <= (read.at(-1)?.sequenceFrom ?? -1) ||
          payloadBytes === null ||
          typeof isLast !== "boolean" ||
          typeof institutionId !== "string" ||
          !UUID.test(institutionId) ||
          !isHash(segmentHash) ||
          !isHash(headSegmentHash) ||
          !textOrNull(receiptPayload) ||
          (receiptPayload === null) !== (receiptSignature === null) ||
          !textOrNull(initialDocument) ||
          !textOrNull(startDocument)
        ) {
          return unavailable("invalid_row");
        }
        if (first === null) {
          // The segment a part starts from is the one asked for, and only it has a stored text.
          if (seams === 1 ? sequenceFrom !== from.sequence : startDocument !== null) {
            return unavailable("invalid_row");
          }
          first = { institutionId, headSegmentHash, initialDocument, startDocument };
        } else if (
          institutionId !== first.institutionId ||
          headSegmentHash !== first.headSegmentHash ||
          initialDocument !== null ||
          startDocument !== null
        ) {
          return unavailable("invalid_row");
        }
        const receipt =
          receiptPayload === null
            ? { receipt: null, receiptMismatch: null }
            : await receiptOf(receiptPayload, receiptSignature, {
                evidencePackageId,
                evidenceDomainId,
              });
        read.push({ position, sequenceFrom, segmentHash, payloadBytes, ...receipt });
        reachesEnd = isLast;
      }
      if (first === null) return unavailable("invalid_row");
      return {
        status: "found",
        part: {
          ...first,
          seam: seams === 1 ? (read[0] ?? null) : null,
          segments: read.slice(seams),
          reachesEnd,
        },
      };
    },

    async recordPart({ evidencePackageId, from, to, proof }) {
      const length = to.position - from.position;
      if (
        !isEvidenceDomainId(evidenceDomainId) ||
        !isPackageId(evidencePackageId) ||
        !isFrom(from) ||
        !isPosition(to.position) ||
        length < 1 ||
        length > MAX_PART_SEGMENTS ||
        !isCount(to.sequence) ||
        !isHash(to.segmentHash) ||
        (proof !== null &&
          (!isHash(proof.receiptHash) || !isHash(proof.documentHash) || proof.keyIds.length === 0))
      ) {
        return unavailable("invalid_request");
      }
      return outcomeOf(
        RECORD_SQL,
        [
          evidenceDomainId,
          evidencePackageId,
          checkVersion,
          proof === null ? "broken" : "verified",
          from.position,
          from.sequence,
          to.position,
          to.sequence,
          to.segmentHash,
          proof?.receiptHash ?? null,
          proof?.documentHash ?? null,
          [...(proof?.keyIds ?? [])],
        ],
        ["recorded", "exists", "not_found"],
      );
    },

    async saveStart(evidencePackageId, position, segmentHash, document) {
      if (
        !isEvidenceDomainId(evidenceDomainId) ||
        !isPackageId(evidencePackageId) ||
        !isPosition(position) ||
        !isHash(segmentHash)
      ) {
        return unavailable("invalid_request");
      }
      return outcomeOf(
        START_SQL,
        [evidenceDomainId, evidencePackageId, position, segmentHash, document],
        ["recorded", "exists", "not_found", "mismatch"],
      );
    },
  };
}
