import type { SigningKeyProvider } from "../external/keys/signing-key-provider.ts";
import { isSignatureEnvelope, type SignatureEnvelope } from "../domain/forensics/signature.ts";
import {
  digestSubmissionReceiptPayloadV2,
  isSignedSubmissionReceiptV2,
  isSubmissionReceiptPayloadV2,
  type SignedSubmissionReceiptV2,
} from "../domain/forensics/submission-receipt-v2.ts";
import type { SubmissionReceiptExpectationV2 } from "../domain/forensics/submission-receipt-verifier-v2.ts";
import type { WithActor } from "../database/with-actor.ts";

/**
 * DAN-291 (#746, 291b): the submission receipt v2 is signed and bound once,
 * then returned unchanged (docs/contracts/submission-receipt-v2.md). A bound
 * receipt is read first and returned without the signer. Otherwise the
 * database freezes an attempt in a short transaction, the web process checks
 * the frozen text against the submission, signs and verifies it outside any
 * transaction, and binds it in a new one. Every success hands out the row the
 * database stored, never the signature made here, so the first answer equals
 * every later one, also when two tabs race (R2). Anything else fails closed.
 *
 * `evidenceRecord` is the database's statement, `continuous` or `with_gaps`
 * (OS-2): the payload check admits only those two, and the receipt keeps the
 * one it was frozen with. It is not part of what the caller expects.
 */

/** What the reconstruction and the stored submission fix; the receipt itself states `evidenceRecord`. */
export type SubmissionReceiptExpectation = Omit<SubmissionReceiptExpectationV2, "evidenceRecord">;

export type SubmissionReceiptIssue =
  | { status: "signed"; receipt: SignedSubmissionReceiptV2 }
  | { status: "unavailable"; code: string };

export type SubmissionReceiptDependencies = { withActor: WithActor; signer: SigningKeyProvider };

const READ_SQL = `SELECT outcome, receipt_payload, payload_digest_sha256, signature
  FROM app.read_submission_receipt($1::uuid)`;
const PREPARE_SQL = `SELECT outcome, issuance_id::text AS issuance_id, receipt_payload, payload_digest_sha256
  FROM app.prepare_submission_receipt($1::uuid, $2, $3)`;
const ATTACH_SQL = `SELECT outcome, receipt_payload, payload_digest_sha256, signature
  FROM app.attach_submission_receipt($1::uuid, $2, $3::jsonb)`;

export type ReceiptRow = Record<
  "outcome" | "receipt_payload" | "payload_digest_sha256" | "signature",
  unknown
>;
type PreparedRow = Record<
  "outcome" | "issuance_id" | "receipt_payload" | "payload_digest_sha256",
  unknown
>;

const fail = (code: string): SubmissionReceiptIssue => ({ status: "unavailable", code });
const single = <T>(rows: T[]): T | undefined => (rows.length === 1 ? rows[0] : undefined);

/** The database text must be v2, byte for byte its own JCS, hash to the stored digest and name this submission. */
export async function checkedPayload(
  text: unknown,
  digest: unknown,
  expected: Partial<SubmissionReceiptExpectation>,
) {
  if (typeof text !== "string" || typeof digest !== "string") return null;
  try {
    const payload: unknown = JSON.parse(text);
    if (!isSubmissionReceiptPayloadV2(payload)) return null;
    const computed = await digestSubmissionReceiptPayloadV2(payload);
    if (computed.canonical !== text || computed.sha256 !== digest) return null;
    const named = payload as Record<string, unknown>;
    if (Object.entries(expected).some(([field, value]) => named[field] !== value)) return null;
    return { payload, ...computed };
  } catch {
    return null;
  }
}

/** A stored row as the receipt on the wire, or null when any part is not what this submission needs. */
export async function storedReceipt(
  row: Pick<ReceiptRow, "receipt_payload" | "payload_digest_sha256" | "signature">,
  expected: Partial<SubmissionReceiptExpectation>,
) {
  const checked = await checkedPayload(row.receipt_payload, row.payload_digest_sha256, expected);
  if (!checked) return null;
  const receipt = {
    payload: checked.payload,
    payloadDigestSha256: checked.sha256,
    signature: row.signature,
  };
  return isSignedSubmissionReceiptV2(receipt) ? receipt : null;
}

/** The signature of exactly this key over the frozen text, verified; null for anything else. */
export async function signedWith(
  signer: SigningKeyProvider,
  key: { keyId: string; keyVersion: string },
  signingInput: Uint8Array,
): Promise<SignatureEnvelope | null> {
  try {
    const signed = await signer.sign(signingInput);
    if (!signed.ok) return null;
    const signature: unknown = signed.value;
    if (
      !isSignatureEnvelope(signature) ||
      signature.algorithm !== "Ed25519" ||
      signature.keyId !== key.keyId ||
      signature.keyVersion !== key.keyVersion
    ) {
      return null;
    }
    const verified = await signer.verify(signingInput, signature);
    return verified.ok && verified.value === true ? signature : null;
  } catch {
    return null;
  }
}

export async function issueSubmissionReceiptV2(
  deps: SubmissionReceiptDependencies,
  token: string,
  expected: SubmissionReceiptExpectation,
): Promise<SubmissionReceiptIssue> {
  try {
    const { rows } = await deps.withActor(token, (tx) =>
      tx.query<ReceiptRow>(READ_SQL, [expected.submissionId]),
    );
    const read = single(rows);
    if (read?.outcome === "found") {
      const receipt = await storedReceipt(read, expected);
      return receipt ? { status: "signed", receipt } : fail("receipt_stored_malformed");
    }
    if (read?.outcome !== "none") return fail("receipt_read_outcome");
  } catch {
    return fail("receipt_read_failed");
  }

  let prepared: PreparedRow | undefined;
  let keyId: string;
  let keyVersion: string;
  try {
    const key = await deps.signer.publicVerificationKey();
    if (!key.ok) return fail("receipt_prepare_failed");
    ({ keyId, keyVersion } = key.value);
    const { rows } = await deps.withActor(token, (tx) =>
      tx.query<PreparedRow>(PREPARE_SQL, [expected.submissionId, keyId, keyVersion]),
    );
    prepared = single(rows);
  } catch {
    return fail("receipt_prepare_failed");
  }
  if (prepared?.outcome !== "prepared" || typeof prepared.issuance_id !== "string")
    return fail("receipt_prepare_outcome");
  const issuanceId = prepared.issuance_id;
  const checked = await checkedPayload(
    prepared.receipt_payload,
    prepared.payload_digest_sha256,
    expected,
  );
  if (!checked) return fail("receipt_payload_mismatch");

  const signature = await signedWith(deps.signer, { keyId, keyVersion }, checked.signingInput);
  if (signature === null) return fail("signing");

  try {
    const { rows } = await deps.withActor(token, (tx) =>
      tx.query<ReceiptRow>(ATTACH_SQL, [issuanceId, checked.sha256, JSON.stringify(signature)]),
    );
    const bound = single(rows);
    if (bound?.outcome !== "attached" && bound?.outcome !== "existing")
      return fail("receipt_attach_outcome");
    const receipt = await storedReceipt(bound, expected);
    return receipt ? { status: "signed", receipt } : fail("receipt_attached_malformed");
  } catch {
    return fail("receipt_attach_failed");
  }
}
