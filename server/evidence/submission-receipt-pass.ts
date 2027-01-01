import { isEvidenceDomainId } from "../domain/index.ts";

import {
  checkedPayload,
  type ReceiptRow,
  signedWith,
  storedReceipt,
  type SubmissionReceiptDependencies,
} from "./submission-receipt.ts";
import type { SubmissionTimeStamping } from "./submission-timestamp.ts";
import { readRecord, type VerdictQuery } from "./submission-verdict.ts";

/**
 * R-203: a submission is recorded before its record of origin is checked, so
 * its receipt may have to wait. Once the worker has confirmed the record
 * (complete), this pass signs the receipt: the same v2 text the web process
 * freezes, checked against the record, signed and verified outside any
 * transaction, and bound by the database. A submission whose record is
 * incomplete or unreadable is never listed, because the v2 receipt has no
 * value for it. The database leaves a submission alone for a quarter of an
 * hour after a text was frozen for it, so an outage of the signer does not
 * pile them up. Counts only leave this module: no id, text or digest.
 */
export type SubmissionReceiptPassDeps = {
  query: VerdictQuery;
  evidenceDomainId: string;
  signer: SubmissionReceiptDependencies["signer"];
  /** Time stamps of the bound receipt, as submitWork asks for them. */
  timeStamping?: Pick<SubmissionTimeStamping, "schedule"> | undefined;
  /** Submissions per pass, 1 to 1000. */
  batchLimit?: number;
};

export type SubmissionReceiptPass = {
  listed: number;
  /** Bound now, or found bound by the web process in the meantime. */
  signed: number;
  /** Left for a later pass. */
  unavailable: number;
};

const LIST_SQL =
  'SELECT submission_id AS "submissionId" FROM app.worker_submissions_awaiting_receipt($1::uuid, $2::integer, $3::uuid)';
const PREPARE_SQL = `SELECT outcome, issuance_id::text AS issuance_id, receipt_payload, payload_digest_sha256
  FROM app.worker_prepare_submission_receipt($1::uuid, $2::uuid, $3, $4)`;
const ATTACH_SQL = `SELECT outcome, receipt_payload, payload_digest_sha256, signature
  FROM app.worker_attach_submission_receipt($1::uuid, $2::uuid, $3, $4::jsonb)`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

type Key = { keyId: string; keyVersion: string };
type Row = Partial<Record<keyof ReceiptRow | "issuance_id", unknown>>;

/** `signer`: nothing else can be signed now either. */
type Issued = "signed" | "unavailable" | "signer";

async function issue(
  deps: SubmissionReceiptPassDeps,
  key: Key,
  submissionId: string,
): Promise<Issued> {
  const one = async (sql: string, values: readonly unknown[]) => {
    const { rows } = await deps.query(sql, values);
    return rows.length === 1 ? (rows[0] as Row) : undefined;
  };
  const read = await readRecord(deps, submissionId);
  if (read.status !== "found") return "unavailable";
  const { record } = read;
  const expected = {
    submissionId,
    evidenceDomainId: deps.evidenceDomainId,
    principalId: record.principalId,
    documentId: record.documentId,
    evidencePackageId: record.evidencePackageId,
    revision: record.revision,
    artifactSha256: record.contentHash,
    evidenceHeadSegmentHash: record.head.segmentHash,
  };
  const prepared = await one(PREPARE_SQL, [
    deps.evidenceDomainId,
    submissionId,
    key.keyId,
    key.keyVersion,
  ]);
  if (prepared?.outcome !== "prepared" || typeof prepared.issuance_id !== "string")
    return "unavailable";
  const checked = await checkedPayload(
    prepared.receipt_payload,
    prepared.payload_digest_sha256,
    expected,
  );
  if (!checked) return "unavailable";
  const signature = await signedWith(deps.signer, key, checked.signingInput);
  if (signature === null) return "signer";
  const bound = await one(ATTACH_SQL, [
    deps.evidenceDomainId,
    prepared.issuance_id,
    checked.sha256,
    JSON.stringify(signature),
  ]);
  if (bound?.outcome !== "attached" && bound?.outcome !== "existing") return "unavailable";
  const receipt = await storedReceipt(bound as ReceiptRow, expected);
  if (!receipt) return "unavailable";
  try {
    deps.timeStamping?.schedule({
      institutionId: record.institutionId,
      submissionId,
      receiptSha256: receipt.payloadDigestSha256,
    });
  } catch {
    // The stamp is evidence next to the receipt; the receipt stands without it.
  }
  return "signed";
}

/**
 * One pass over the submissions whose confirmed record has no receipt yet.
 * Throws only when they cannot be listed; any other fault is a count.
 */
export async function runSubmissionReceiptPass(
  deps: SubmissionReceiptPassDeps,
  after: string | null = null,
): Promise<{ pass: SubmissionReceiptPass; next: string | null }> {
  const pass: SubmissionReceiptPass = { listed: 0, signed: 0, unavailable: 0 };
  const limit = deps.batchLimit ?? 100;
  if (
    !isEvidenceDomainId(deps.evidenceDomainId) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 1000
  )
    throw new RangeError("submissionReceiptPass: invalid configuration");
  const { rows } = await deps.query(LIST_SQL, [deps.evidenceDomainId, limit, after]);
  const ids = rows
    .map((row) => (row as { submissionId?: unknown }).submissionId)
    .filter((id): id is string => typeof id === "string" && UUID.test(id));
  if (ids.length !== rows.length) throw new TypeError("submissionReceiptPass: malformed list");
  if (ids.length === 0) return { pass, next: null };
  pass.listed = ids.length;
  const key = await deps.signer.publicVerificationKey().catch(() => null);
  if (key === null || !key.ok) {
    pass.unavailable = ids.length;
    return { pass, next: after };
  }
  for (const id of ids) {
    const issued = await issue(deps, key.value, id).catch(() => "unavailable" as const);
    if (issued === "signed") pass.signed += 1;
    else if (issued === "signer") {
      pass.unavailable = ids.length - pass.signed;
      return { pass, next: after };
    } else pass.unavailable += 1;
  }
  // A full page may have more behind it, as in the verdict pass.
  return { pass, next: ids.length === limit ? (ids[ids.length - 1] ?? null) : null };
}
