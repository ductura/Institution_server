import {
  digestSubmissionReceiptPayloadV4,
  isEvidenceDomainId,
  isSignedSubmissionReceiptV4,
  isSubmissionReceiptPayloadV4,
} from "../domain/index.ts";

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
 * its receipt may have to wait. Once the worker has checked the record, this
 * pass signs the receipt whose text the database froze, outside any
 * transaction, and the database binds it. For a confirmed record that is the
 * same v2 text the web process freezes, checked here against the record. For
 * an incomplete or unreadable one it is a v4 text, which says of the record
 * only that its continuity is not confirmed; the record is then not read. The
 * database decides which of the two a submission gets, and leaves a submission
 * alone for a quarter of an hour after a text was frozen for it, so an outage
 * of the signer does not pile them up. Counts only leave this module: no id,
 * text or digest.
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

/** What the frozen text must name, whatever the record says. */
type Named = { submissionId: string; evidenceDomainId: string };
/** A text that may be signed, and the check of the row bound for it. */
type Frozen = {
  sha256: string;
  signingInput: Uint8Array<ArrayBuffer>;
  /** The digest of the bound receipt, or null when it is not this one. */
  bound: (row: ReceiptRow) => Promise<string | null>;
  /** v2 only: the institution whose time stamps the receipt gets. */
  institutionId: string | null;
};

type Key = { keyId: string; keyVersion: string };
type Row = Partial<Record<keyof ReceiptRow | "issuance_id", unknown>>;

/** `signer`: nothing else can be signed now either. */
type Issued = "signed" | "unavailable" | "signer";

const parsed = (text: unknown): unknown => {
  if (typeof text !== "string") return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** The text must be v4, byte for byte its own JCS, hash to its digest and name this submission. */
async function checkedV4(text: unknown, digest: unknown, named: Named) {
  const payload = parsed(text);
  if (
    !isSubmissionReceiptPayloadV4(payload) ||
    payload.submissionId !== named.submissionId ||
    payload.evidenceDomainId !== named.evidenceDomainId
  )
    return null;
  const computed = await digestSubmissionReceiptPayloadV4(payload);
  return computed.canonical === text && computed.sha256 === digest
    ? { payload, ...computed }
    : null;
}

async function frozenV4(row: Row, named: Named): Promise<Frozen | null> {
  const checked = await checkedV4(row.receipt_payload, row.payload_digest_sha256, named);
  if (!checked) return null;
  return {
    sha256: checked.sha256,
    signingInput: checked.signingInput,
    institutionId: null,
    bound: async ({ receipt_payload: text, payload_digest_sha256: digest, signature }) => {
      const stored = await checkedV4(text, digest, named);
      if (!stored) return null;
      const receipt = { payload: stored.payload, payloadDigestSha256: stored.sha256, signature };
      return isSignedSubmissionReceiptV4(receipt) ? receipt.payloadDigestSha256 : null;
    },
  };
}

async function frozenV2(
  deps: SubmissionReceiptPassDeps,
  row: Row,
  named: Named,
): Promise<Frozen | null> {
  const read = await readRecord(deps, named.submissionId);
  if (read.status !== "found") return null;
  const { record } = read;
  const expected = {
    ...named,
    principalId: record.principalId,
    documentId: record.documentId,
    evidencePackageId: record.evidencePackageId,
    revision: record.revision,
    artifactSha256: record.contentHash,
    evidenceHeadSegmentHash: record.head.segmentHash,
  };
  const checked = await checkedPayload(row.receipt_payload, row.payload_digest_sha256, expected);
  if (!checked) return null;
  return {
    sha256: checked.sha256,
    signingInput: checked.signingInput,
    institutionId: record.institutionId,
    bound: async (stored) => (await storedReceipt(stored, expected))?.payloadDigestSha256 ?? null,
  };
}

async function issue(
  deps: SubmissionReceiptPassDeps,
  key: Key,
  submissionId: string,
): Promise<Issued> {
  const one = async (sql: string, values: readonly unknown[]) => {
    const { rows } = await deps.query(sql, values);
    return rows.length === 1 ? (rows[0] as Row) : undefined;
  };
  const { evidenceDomainId } = deps;
  const named = { submissionId, evidenceDomainId };
  const prepared = await one(PREPARE_SQL, [
    evidenceDomainId,
    submissionId,
    key.keyId,
    key.keyVersion,
  ]);
  if (prepared?.outcome !== "prepared" || typeof prepared.issuance_id !== "string")
    return "unavailable";
  const frozen = isSubmissionReceiptPayloadV4(parsed(prepared.receipt_payload))
    ? await frozenV4(prepared, named)
    : await frozenV2(deps, prepared, named);
  if (!frozen) return "unavailable";
  const signature = await signedWith(deps.signer, key, frozen.signingInput);
  if (signature === null) return "signer";
  const bound = await one(ATTACH_SQL, [
    evidenceDomainId,
    prepared.issuance_id,
    frozen.sha256,
    JSON.stringify(signature),
  ]);
  if (bound?.outcome !== "attached" && bound?.outcome !== "existing") return "unavailable";
  const receiptSha256 = await frozen.bound(bound as ReceiptRow);
  if (receiptSha256 === null) return "unavailable";
  // A time stamp belongs to a v2 receipt (submission-timestamp.ts).
  if (frozen.institutionId !== null) {
    try {
      deps.timeStamping?.schedule({
        institutionId: frozen.institutionId,
        submissionId,
        receiptSha256,
      });
    } catch {
      // The stamp is evidence next to the receipt; the receipt stands without it.
    }
  }
  return "signed";
}

/**
 * One pass over the submissions whose checked record has no receipt yet.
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
