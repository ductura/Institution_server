// NF-S-EVID-IZVOZ-SRV: an invented signed record for the export tests. The
// segments are the golden vectors' invented chain; the receipts are signed
// here with an ephemeral key, bound to each segment as the server binds them
// (as scripts/evidence-verify/chain.test.ts does). No person, institution or
// text in it is real.
import { generateKeyPairSync, sign } from "node:crypto";

import {
  canonicalizeJcs,
  digestEvidenceReceiptPayloadV2,
  verifyCanonicalEvidencePayloadV2,
  type EvidenceDomainKey,
  type EvidenceReceiptPayloadV2,
  type JcsJsonValue,
  type SignedEvidenceReceiptV2,
} from "../../domain/index.ts";
import { fromHex, loadGoldenVectors } from "../../domain/forensics/golden-vectors/index.ts";

import type { EvidenceExportNotice } from "./format.ts";

// Random version 4 UUIDs drawn for these tests; they name no institution and no person.
export const DOMAIN = "5e2b7c91-3f4a-4d68-9b1e-7a2c4f6d8e10";
export const INSTITUTION = "9d4f1a2b-6c3e-4b57-8a90-1e2f3c4d5b6a";
export const PRINCIPAL = "2a7e9c41-8b5d-4f36-a1c2-3d4e5f6a7b8c";
const KEY_ID = "nf-s-evid-izvoz-test-key";

/** An invented notice, so the tests do not depend on the catalogue's words. */
export const NOTICE: EvidenceExportNotice = {
  notSubmission: "Izmisljena napomena: ovo nije predaja.",
  integrity: "Izmisljena napomena o potpisima.",
  times: "Izmisljena napomena o vremenu.",
  contents: "Izmisljena napomena o sadrzaju.",
  check: "Izmisljena napomena o provjeri.",
};

export type SignedRecord = {
  readonly documentId: string;
  readonly evidencePackageId: string;
  readonly segments: Uint8Array[];
  readonly receipts: SignedEvidenceReceiptV2[];
  readonly keys: EvidenceDomainKey[];
  /** The canonical document the golden chain starts from (not a revision 0). */
  readonly initialDocument: string;
  readonly initialDocumentHash: string;
};

/** A key pair whose public half is a receipt key of DOMAIN. */
export function makeSigner(keyId = KEY_ID) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const key: EvidenceDomainKey = {
    algorithm: "Ed25519",
    keyId,
    keyVersion: "1",
    encoding: "spki-der",
    keyBase64Url: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
    evidenceDomainId: DOMAIN,
    purpose: "receipt",
    validFrom: "2026-01-01T00:00:00.000Z",
    validTo: null,
    revokedAt: null,
  };
  return { privateKey, key };
}

/** The golden chain with a signed receipt v2 for each segment. */
export async function signedRecord(signer = makeSigner()): Promise<SignedRecord> {
  const { chain } = loadGoldenVectors();
  const segments = chain.segments.map((s) => fromHex(s.canonicalUtf8Hex));
  const receipts: SignedEvidenceReceiptV2[] = [];
  let previous: { hash: string; receiptId: string } | null = null;
  let documentId = "";
  let initialDocumentHash = "";
  for (const [index, bytes] of segments.entries()) {
    const verified = await verifyCanonicalEvidencePayloadV2(bytes);
    if (!verified.ok) throw new Error("test segment is not canonical");
    const segment = verified.segment;
    if (index === 0) initialDocumentHash = segment.initialDocumentHash;
    documentId = segment.documentId;
    const payload: EvidenceReceiptPayloadV2 = {
      receiptSchema: "ductus-evidence-receipt-v2",
      receiptId: `potvrda-izmisljena-${index + 1}`,
      evidenceDomainId: DOMAIN,
      evidencePackageId: chain.evidencePackageId,
      documentId: segment.documentId,
      revision: index + 1,
      clientTransactionId: `tx-izmisljena-${index + 1}`,
      principalId: PRINCIPAL,
      sessionId: segment.sessionId,
      segmentId: segment.segmentId,
      segmentHash: verified.sha256,
      predecessorSegmentHash: previous?.hash ?? null,
      previousReceiptId: previous?.receiptId ?? null,
      evidenceSchema: segment.evidenceSchema,
      evidenceProfileId: segment.evidenceProfileId,
      sequenceFrom: segment.sequenceFrom,
      sequenceTo: segment.sequenceTo,
      eventCount: segment.events.length,
      payloadBytes: verified.byteLength,
      acceptedAt: new Date(Date.parse("2026-10-12T08:45:00.000Z") + index * 60_000).toISOString(),
    };
    const digest = await digestEvidenceReceiptPayloadV2(payload);
    receipts.push({
      payload,
      payloadDigestSha256: digest.sha256,
      signature: {
        algorithm: "Ed25519",
        keyId: signer.key.keyId,
        keyVersion: "1",
        signatureEncoding: "raw",
        signatureBase64Url: sign(null, digest.signingInput, signer.privateKey).toString(
          "base64url",
        ),
      },
    });
    previous = { hash: verified.sha256, receiptId: payload.receiptId };
  }
  return {
    documentId,
    evidencePackageId: chain.evidencePackageId,
    segments,
    receipts,
    keys: [signer.key],
    initialDocument: canonicalizeJcs(chain.documentStates[0]!.value as JcsJsonValue),
    initialDocumentHash,
  };
}
