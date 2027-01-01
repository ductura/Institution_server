import {
  isEvidenceDomainId,
  isReceiptPrincipalId,
  type EvidenceDomainKey,
} from "../domain/index.ts";
import type { InstitutionEvidencePayloadReader } from "../external/storage/index.ts";

import type { EvidenceReconstructionOutcome } from "./evidence-reconstruction.ts";
import { reconstructRecordedSubmission, type SubmittedKind } from "./submission-record.ts";
import type { SubmissionRecord } from "./submission-reconstruction.ts";

/**
 * F4-PM2-R01 (Ductus#2059): the worker's second reconstruction of a recorded
 * submission. The submission route stays synchronous; afterwards the worker
 * (ductus_worker, the domain of its own configuration) lists the submissions
 * without a verdict, reads the record of each, reconstructs the revision with
 * the very same checks as the route and hands the database the hash it got.
 * The database, not the worker, says `verified` or `mismatch`, by comparing
 * that hash with the one the submission was recorded with.
 *
 * R-203: a submission is recorded whatever the state of its record of origin,
 * so the pass also says which state that is (app.worker_keep_submission_record_check):
 * complete; incomplete, when segments do not continue one another, with the
 * segments the part starts and ends at; or unreadable. An outage (storage,
 * record), a payload the storage does not find (F4S-06) and a segment whose
 * receipt is not signed yet are no verdict on the record: the submission is
 * tried again in a later pass. The database counts those checks, at most one an
 * hour, and after a limited number of them keeps the record as unreadable. Keys
 * that cannot be read are a fault of the whole domain and are never counted.
 * Counts only leave this module: no id, text or hash.
 */

/** One statement on the worker's connection, as the checkpoint store takes it. */
export type VerdictQuery = (
  text: string,
  values: readonly unknown[],
) => Promise<{ rows: readonly unknown[] }>;

export type VerdictKeysRead =
  { status: "ok"; keys: EvidenceDomainKey[] } | { status: "unavailable"; reason: string };

export type SubmissionVerdictDeps = {
  query: VerdictQuery;
  evidenceDomainId: string;
  payloads: InstitutionEvidencePayloadReader;
  /** The receipt keys of the domain (`readReceiptKeys` over the worker's pool). */
  readKeys: (evidenceDomainId: string) => Promise<VerdictKeysRead>;
  /** Submissions per pass, 1 to 1000. */
  batchLimit?: number;
};

export type SubmissionVerdictPass = {
  listed: number;
  /** The record gives the submitted text. */
  complete: number;
  incomplete: number;
  /** Operations look into these: the record does not give the submitted text. */
  unreadable: number;
  /** Left for a later pass: an outage or a record the worker cannot take whole. */
  unavailable: number;
};

type RecordState = "complete" | "incomplete" | "unreadable" | "unavailable";
/** What one check says: the state, the reconstructed hash, the first and the last break. */
type RecordCheck = readonly [
  state: RecordState,
  contentHash: string | null,
  breakFrom: string | null,
  breakTo: string | null,
];
const UNAVAILABLE: RecordCheck = ["unavailable", null, null, null];
const UNREADABLE: RecordCheck = ["unreadable", null, null, null];

/** The state of the record from the outcome of its reconstruction. */
function recordCheck(
  outcome: EvidenceReconstructionOutcome,
  segments: SubmissionRecord["segments"],
): RecordCheck {
  const at = (index: number | undefined) =>
    index === undefined ? null : (segments[index]?.segmentHash ?? null);
  switch (outcome.status) {
    case "match":
      return ["complete", outcome.documentSha256, null, null];
    // The breaks are known and the record still gives the text across them.
    case "match_across_gaps": {
      const from = at(outcome.breaks[0]?.index);
      const to = at(outcome.breaks.at(-1)?.index);
      return from === null || to === null
        ? UNREADABLE
        : ["incomplete", outcome.documentSha256, from, to];
    }
    // Only the first break is known: the part is open to the submission.
    case "discontinuity": {
      const from = at(outcome.discontinuity.index);
      return from === null ? UNREADABLE : ["incomplete", null, from, null];
    }
    case "mismatch":
      return outcome.reason === "missing_payload" || outcome.reason === "receipt_missing"
        ? UNAVAILABLE
        : UNREADABLE;
    case "no_evidence":
      return UNREADABLE;
    case "unavailable":
      return UNAVAILABLE;
  }
}

const LIST_SQL =
  'SELECT submission_id AS "submissionId" FROM app.worker_submissions_to_reconstruct($1::uuid, $2::integer, $3::uuid)';
const RECORD_SQL = `SELECT outcome, institution_id AS "institutionId", evidence_package_id AS "evidencePackageId",
       evidence_domain_id AS "evidenceDomainId", document_id AS "documentId", principal_id AS "principalId",
       revision::text AS "revision", content_hash AS "contentHash", head_segment_hash AS "headSegmentHash",
       segment_count AS "segmentCount", segments, document_kind AS "documentKind"
  FROM app.worker_submission_record($1::uuid, $2::uuid)`;
const KEEP_SQL =
  "SELECT app.worker_keep_submission_record_check($1::uuid, $2::uuid, $3, $4, $5, $6) AS outcome";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

type ReadRecord =
  | { status: "found"; record: SubmissionRecord; kind: SubmittedKind }
  /** `unreadable`: the database says that the record cannot be put together. */
  | { status: "unavailable" | "unreadable" };

const PACKAGE_ID = /^[a-z0-9][a-z0-9_-]{0,127}$/u;
const SHA256_HEX = /^[0-9a-f]{64}$/u;
const isSha256Hex = (value: unknown): value is string =>
  typeof value === "string" && SHA256_HEX.test(value);
const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A bigint as the driver gives it (text), or a number, from 1; null for anything else. */
function positive(value: unknown): number | null {
  const n = typeof value === "string" && /^[1-9][0-9]{0,15}$/u.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 1 ? n : null;
}

/** One listed segment, exactly the three keys the RPC builds; null for any other form. */
function listedSegment(value: unknown): SubmissionRecord["segments"][number] | null {
  if (!plain(value) || Object.keys(value).sort().join() !== "receiptPayload,segmentHash,signature")
    return null;
  const { segmentHash, receiptPayload, signature } = value;
  if (!isSha256Hex(segmentHash) || typeof receiptPayload !== "string") return null;
  if (signature === null) return { segmentHash, receipt: null };
  return plain(signature) ? { segmentHash, receipt: { receiptPayload, signature } } : null;
}

/** The `found` row as a record and the kind of its work, or null when any field has another form. */
function recordFromRow(
  row: Record<string, unknown>,
): Omit<ReadRecord & { status: "found" }, "status"> | null {
  const revision = positive(row.revision);
  const segmentCount = positive(row.segmentCount);
  const segments = Array.isArray(row.segments) ? row.segments.map(listedSegment) : null;
  const kind = row.documentKind;
  if (
    typeof row.institutionId !== "string" ||
    !UUID.test(row.institutionId) ||
    typeof row.evidencePackageId !== "string" ||
    !PACKAGE_ID.test(row.evidencePackageId) ||
    !isEvidenceDomainId(row.evidenceDomainId) ||
    typeof row.documentId !== "string" ||
    row.documentId === "" ||
    !isReceiptPrincipalId(row.principalId) ||
    revision === null ||
    !isSha256Hex(row.contentHash) ||
    !isSha256Hex(row.headSegmentHash) ||
    segmentCount === null ||
    segments === null ||
    segments.length !== segmentCount ||
    !segments.every((segment) => segment !== null) ||
    (kind !== "text" && kind !== "slides" && kind !== "spreadsheet")
  ) {
    return null;
  }
  return {
    kind,
    record: {
      institutionId: row.institutionId,
      evidencePackageId: row.evidencePackageId,
      evidenceDomainId: row.evidenceDomainId,
      documentId: row.documentId,
      principalId: row.principalId,
      revision,
      contentHash: row.contentHash,
      head: { segmentHash: row.headSegmentHash, segmentCount },
      segments: segments as SubmissionRecord["segments"],
    },
  };
}

/** The record of one submission as the database gives it to the worker. Never throws. */
export async function readRecord(
  deps: Pick<SubmissionVerdictDeps, "query" | "evidenceDomainId">,
  submissionId: string,
): Promise<ReadRecord> {
  let rows: readonly unknown[];
  try {
    rows = (await deps.query(RECORD_SQL, [deps.evidenceDomainId, submissionId])).rows;
  } catch {
    return { status: "unavailable" };
  }
  const row = rows.length === 1 && plain(rows[0]) ? rows[0] : undefined;
  if (row?.outcome === "unavailable") return { status: "unreadable" };
  if (row === undefined || row.outcome !== "found") return { status: "unavailable" };
  const read = recordFromRow(row);
  return read === null ? { status: "unavailable" } : { status: "found", ...read };
}

/** Reads and reconstructs the record of one submission. Never throws. */
async function checkRecord(
  deps: SubmissionVerdictDeps,
  keys: EvidenceDomainKey[],
  submissionId: string,
): Promise<RecordCheck> {
  const read = await readRecord(deps, submissionId);
  if (read.status !== "found") return read.status === "unreadable" ? UNREADABLE : UNAVAILABLE;
  try {
    const outcome = await reconstructRecordedSubmission(
      { payloads: deps.payloads, keys, log: () => undefined },
      read.record,
      read.kind,
    );
    return recordCheck(outcome, read.record.segments);
  } catch {
    return UNAVAILABLE;
  }
}

/** One pass over the submissions without a verdict. Never throws: a fault is a count. */
export async function runSubmissionVerdictPass(
  deps: SubmissionVerdictDeps,
  after: string | null = null,
): Promise<{ pass: SubmissionVerdictPass; next: string | null }> {
  const pass: SubmissionVerdictPass = {
    listed: 0,
    complete: 0,
    incomplete: 0,
    unreadable: 0,
    unavailable: 0,
  };
  const limit = deps.batchLimit ?? 100;
  if (
    !isEvidenceDomainId(deps.evidenceDomainId) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 1000
  )
    throw new RangeError("submissionVerdict: invalid configuration");
  let ids: string[];
  try {
    const { rows } = await deps.query(LIST_SQL, [deps.evidenceDomainId, limit, after]);
    ids = rows
      .map((row) => (row as { submissionId?: unknown }).submissionId)
      .filter((id): id is string => typeof id === "string" && UUID.test(id));
    if (ids.length !== rows.length) return { pass, next: after }; // a row of another shape: nothing is trusted
  } catch {
    return { pass, next: after };
  }
  pass.listed = ids.length;
  // A full page may have more behind it: the next pass goes on after its last id, so a
  // submission that cannot be reconstructed now never holds back the newer ones.
  const next = ids.length === limit ? (ids[ids.length - 1] ?? null) : null;
  if (ids.length === 0) return { pass, next: null };
  const keys = await deps.readKeys(deps.evidenceDomainId).catch(() => null);
  if (keys === null || keys.status !== "ok") {
    pass.unavailable = ids.length;
    return { pass, next: after };
  }
  for (const id of ids) {
    const check = await checkRecord(deps, keys.keys, id);
    try {
      const { rows } = await deps.query(KEEP_SQL, [deps.evidenceDomainId, id, ...check]);
      const outcome = rows.length === 1 ? (rows[0] as { outcome?: unknown }).outcome : undefined;
      if (outcome === "complete" || outcome === "incomplete" || outcome === "unreadable")
        pass[outcome] += 1;
      else if (outcome !== "exists") pass.unavailable += 1;
    } catch {
      pass.unavailable += 1;
    }
  }
  return { pass, next };
}
