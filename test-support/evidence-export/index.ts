// NF-S-EVID-IZVOZ-SRV: an invented signed record for the evidence export
// tests. The segments are the invented v2 work of test-support/v2-work (its
// steps replay with the server's own replayer); the receipts are signed here
// with an ephemeral key and bound to each segment as the server binds them
// (as scripts/evidence-verify/chain.test.ts does). No person, institution or
// text in it is real.
import { createHash, generateKeyPairSync, sign } from "node:crypto";

import { SERVER_VERSION } from "../../server/config/index.ts";
import { API_VERSION } from "../../server/contracts/index.ts";
import type { EvidenceExportNotice } from "../../server/evidence/index.ts";
import {
  canonicalizeJcs,
  digestEvidenceReceiptPayloadV2,
  verifyCanonicalEvidencePayloadV2,
  type EvidenceDomainKey,
  type EvidenceReceiptPayloadV2,
  type JcsJsonValue,
  type SignedEvidenceReceiptV2,
} from "../../server/domain/index.ts";
import { buildV2Work } from "../v2-work/index.ts";
import { buildV4Work } from "../v4-work/index.ts";

// Random version 4 UUIDs drawn for these tests; they name no institution and no person.
export const DOMAIN = "5e2b7c91-3f4a-4d68-9b1e-7a2c4f6d8e10";
export const INSTITUTION = "9d4f1a2b-6c3e-4b57-8a90-1e2f3c4d5b6a";
export const PRINCIPAL = "2a7e9c41-8b5d-4f36-a1c2-3d4e5f6a7b8c";
export const PACKAGE = "paket-izmisljeni-izvoz";
export const KEY_ID = "nf-s-evid-izvoz-test-key";

/** A stand-in notice, so the tests do not depend on the catalogue's words. */
export const NOTICE: EvidenceExportNotice = {
  serverVersion: SERVER_VERSION,
  apiVersion: API_VERSION,
  versions: {
    server: "server",
    api: "api",
    chain: "chain",
    unknownClient: "unknown-client",
    rules: "rules",
    empty: "empty",
    shortened: "shortened",
    submissions: {
      title: "submissions",
      none: "never-submitted",
      notListed: "submissions-not-listed",
      shortened: "submissions-shortened",
      submission: "submission",
      api: "api",
      components: "components",
      citationStyle: "style",
      printVersion: "print",
      release: "release",
      profile: "profile",
      notRecorded: "not-recorded",
    },
  },
  quality: {
    title: "quality",
    empty: "q-empty",
    attributable: "q-attributable",
    legible: "q-legible",
    contemporaneous: "q-contemporaneous",
    original: "q-original",
    accurate: "q-accurate",
    complete: "q-complete",
    gaps: "q-gaps",
    start: "q-start",
    consistent: "q-consistent",
    enduring: "q-enduring",
    available: "q-available",
  },
  notSubmission: "notice-not-submission",
  integrity: "notice-integrity",
  times: "notice-times",
  contents: "notice-contents",
  check: "notice-check",
};

export type SignedRecord = {
  readonly documentId: string;
  readonly evidencePackageId: string;
  readonly segments: Uint8Array[];
  /** The SHA-256 of each segment, in chain order. */
  readonly segmentHashes: string[];
  readonly receipts: SignedEvidenceReceiptV2[];
  /** The stored text of each receipt payload: its own JCS. */
  readonly receiptPayloadTexts: string[];
  readonly keys: EvidenceDomainKey[];
  /** The SHA-256 of the canonical document after the last segment. */
  readonly finalDocumentHash: string;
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

/** The same segments with three event numbers skipped before `index`, linked again by hash. */
function withGap(segments: readonly string[], index: number): string[] {
  let predecessor: string | null = null;
  return segments.map((text, i) => {
    const segment = JSON.parse(text) as {
      sequenceFrom: number;
      sequenceTo: number;
      predecessorSegmentHash: string | null;
      events: { sequence: number }[];
    };
    const skipped = i >= index ? 3 : 0;
    segment.sequenceFrom += skipped;
    segment.sequenceTo += skipped;
    segment.predecessorSegmentHash = predecessor;
    for (const event of segment.events) event.sequence += skipped;
    const changed = canonicalizeJcs(segment as unknown as JcsJsonValue);
    predecessor = createHash("sha256").update(changed).digest("hex");
    return changed;
  });
}

/**
 * The invented work with a signed receipt v2 for each segment: the v2 work by
 * default, or the v4 work (test-support/v4-work, ductus-edit-steps-v4), the
 * kind every text work opened since 20261221230000_open_work_v4.sql is.
 */
export async function signedRecord(
  signer = makeSigner(),
  documentVersion: 2 | 4 = 2,
  profiles: readonly string[] = [],
  /** The events of the segments from this index on never came in: three numbers are skipped. */
  gapBefore?: number,
): Promise<SignedRecord> {
  const work = documentVersion === 4 ? await buildV4Work() : await buildV2Work({ profiles });
  const encoder = new TextEncoder();
  const texts = gapBefore === undefined ? work.segments : withGap(work.segments, gapBefore);
  const segments = texts.map((text) => encoder.encode(text));
  const receipts: SignedEvidenceReceiptV2[] = [];
  let previous: { hash: string; receiptId: string } | null = null;
  let documentId = "";
  let finalDocumentHash = "";
  for (const [index, bytes] of segments.entries()) {
    const verified = await verifyCanonicalEvidencePayloadV2(bytes);
    if (!verified.ok) throw new Error("test segment is not canonical");
    const segment = verified.segment;
    documentId = segment.documentId;
    finalDocumentHash = segment.finalDocumentHash;
    const payload: EvidenceReceiptPayloadV2 = {
      receiptSchema: "ductus-evidence-receipt-v2",
      receiptId: `potvrda-izmisljena-${index + 1}`,
      evidenceDomainId: DOMAIN,
      evidencePackageId: PACKAGE,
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
    evidencePackageId: PACKAGE,
    segments,
    segmentHashes: receipts.map((receipt) => receipt.payload.segmentHash),
    receipts,
    receiptPayloadTexts: receipts.map((r) => canonicalizeJcs(r.payload as unknown as JcsJsonValue)),
    keys: [signer.key],
    finalDocumentHash,
  };
}
