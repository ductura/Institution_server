import { hasOnlyKeys, isPlainObject } from "../json/index.ts";
import { sha256WebCrypto } from "./crypto.ts";
import { canonicalizeJcs } from "./jcs.ts";
import { isSignatureEnvelope, type SignatureEnvelope } from "./signature.ts";
import {
  isSubmissionReceiptPayloadV2,
  SUBMISSION_RECEIPT_SCHEMA_V2,
  type SubmissionReceiptPayloadV2,
} from "./submission-receipt-v2.ts";

// R-203: the receipt of a submission whose record of origin is not confirmed as
// unbroken (docs/contracts/submission-receipt-v4.md). It confirms the submitted
// text, its time and its deadline exactly as v2. About the record it says only
// that its continuity is not confirmed: v2's "with_gaps" would claim a gap that
// nobody established, and v2's head segment would name a record that nobody
// could read to its end, so that field is absent. v2 and v3 are unchanged.
export const SUBMISSION_RECEIPT_SCHEMA_V4 = "ductus-submission-receipt-v4" as const;
export const SUBMISSION_RECEIPT_V4_EVIDENCE_RECORD = "continuity_not_confirmed" as const;
export const SUBMISSION_RECEIPT_V4_SIGNING_INPUT_BYTES = 61;
const PREFIX = new TextEncoder().encode(SUBMISSION_RECEIPT_SCHEMA_V4 + "\n");
const SHA256_HEX = /^[0-9a-f]{64}$/;

export type SubmissionReceiptPayloadV4 = Omit<
  SubmissionReceiptPayloadV2,
  "receiptSchema" | "evidenceHeadSegmentHash" | "evidenceRecord"
> & {
  receiptSchema: typeof SUBMISSION_RECEIPT_SCHEMA_V4;
  evidenceRecord: typeof SUBMISSION_RECEIPT_V4_EVIDENCE_RECORD;
};

export type SignedSubmissionReceiptV4 = {
  payload: SubmissionReceiptPayloadV4;
  payloadDigestSha256: string;
  signature: SignatureEnvelope;
};

const PAYLOAD_KEYS = new Set<keyof SubmissionReceiptPayloadV4>([
  "receiptSchema",
  "submissionId",
  "evidenceDomainId",
  "principalId",
  "assignmentId",
  "assignmentVersion",
  "documentId",
  "evidencePackageId",
  "revision",
  "artifactSha256",
  "evidenceRecord",
  "requestedAt",
  "dueAt",
  "afterDeadline",
  "signedAt",
]);
const SIGNED_KEYS = new Set(["payload", "payloadDigestSha256", "signature"]);

/** Exactly the enumerable data fields that will enter JCS; never invoke a getter. */
function dataObject(value: unknown, keys: ReadonlySet<string>): value is Record<string, unknown> {
  return (
    isPlainObject(value) &&
    hasOnlyKeys(value, keys) &&
    Reflect.ownKeys(value).length === keys.size &&
    Object.values(Object.getOwnPropertyDescriptors(value)).every(
      (d) => "value" in d && d.enumerable,
    )
  );
}

export function isSubmissionReceiptPayloadV4(value: unknown): value is SubmissionReceiptPayloadV4 {
  return (
    dataObject(value, PAYLOAD_KEYS) &&
    value.receiptSchema === SUBMISSION_RECEIPT_SCHEMA_V4 &&
    value.evidenceRecord === SUBMISSION_RECEIPT_V4_EVIDENCE_RECORD &&
    // The shared fields keep exactly the v2 rules; the two that v2 states about
    // the record are filled in only for this check.
    isSubmissionReceiptPayloadV2({
      ...value,
      receiptSchema: SUBMISSION_RECEIPT_SCHEMA_V2,
      evidenceHeadSegmentHash: "0".repeat(64),
      evidenceRecord: "with_gaps",
    })
  );
}

/** Format/digest only. Issuers must obtain the payload, signedAt included, from the DB. */
export async function digestSubmissionReceiptPayloadV4(
  payload: SubmissionReceiptPayloadV4,
): Promise<{
  canonical: string;
  sha256: string;
  signingInput: Uint8Array<ArrayBuffer>;
}> {
  if (!isSubmissionReceiptPayloadV4(payload))
    throw new Error("submission receipt v4: not a v4 payload");
  const canonical = canonicalizeJcs(payload);
  const sha256 = await sha256WebCrypto(canonical);
  if (!SHA256_HEX.test(sha256)) throw new Error("submission receipt v4: SHA-256 unavailable");
  const signingInput = new Uint8Array(SUBMISSION_RECEIPT_V4_SIGNING_INPUT_BYTES);
  signingInput.set(PREFIX);
  for (let i = 0; i < 32; i++)
    signingInput[PREFIX.byteLength + i] = Number.parseInt(sha256.slice(2 * i, 2 * i + 2), 16);
  return { canonical, sha256, signingInput };
}

/** Shape only. This checks neither a signature nor a trusted key. */
export function isSignedSubmissionReceiptV4(value: unknown): value is SignedSubmissionReceiptV4 {
  return (
    dataObject(value, SIGNED_KEYS) &&
    isSubmissionReceiptPayloadV4(value.payload) &&
    typeof value.payloadDigestSha256 === "string" &&
    SHA256_HEX.test(value.payloadDigestSha256) &&
    isSignatureEnvelope(value.signature) &&
    value.signature.algorithm === "Ed25519"
  );
}
