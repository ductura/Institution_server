import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isSubmissionReceiptPayloadV2 } from "./submission-receipt-v2.ts";
import { isSubmissionReceiptPayloadV3 } from "./submission-receipt-v3.ts";
import {
  digestSubmissionReceiptPayloadV4,
  isSignedSubmissionReceiptV4,
  isSubmissionReceiptPayloadV4,
  SUBMISSION_RECEIPT_V4_SIGNING_INPUT_BYTES,
  type SubmissionReceiptPayloadV4,
} from "./submission-receipt-v4.ts";

// Synthetic known answer, computed outside this module with Python json and
// hashlib and signed with OpenSSL. Public RFC 8032 test vector 1 seed, never a
// deployed signing key.
const CANONICAL =
  '{"afterDeadline":false,"artifactSha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","assignmentId":"3b7e2f4a-9c1d-4e8b-a5f6-0d2c4b6a8e91","assignmentVersion":1,"documentId":"doc-1","dueAt":"2026-11-02T11:00:00.000000Z","evidenceDomainId":"d21fe0a3-103c-42e5-a29e-c102f9030af5","evidencePackageId":"evidence-1","evidenceRecord":"continuity_not_confirmed","principalId":"72cd1705-85fc-4754-a382-c2500d038368","receiptSchema":"ductus-submission-receipt-v4","requestedAt":"2026-11-02T10:58:00.123456Z","revision":7,"signedAt":"2026-11-02T10:59:00.654321Z","submissionId":"c4a1e9d2-7b3f-4a65-8e0c-1f2d3b4c5a69"}';
const DIGEST = "d983a71f903ac84b5ddd9568e2b76dcf5013bd5f53e673d74a5d48e64a1e2d1f";
const INPUT =
  "6475637475732d7375626d697373696f6e2d726563656970742d76340ad983a71f903ac84b5ddd9568e2b76dcf5013bd5f53e673d74a5d48e64a1e2d1f";
const SIGNATURE =
  "dfe1963c2335107e0a920c443fdbfb29d7c6dc1aeaee37fabff070bba4aa9fc28027bfe474ffee53b58ecae7318e51091e53969f32bc90f8787063a913f5ea0e";

const privateKey = createPrivateKey({
  key: Buffer.from(
    "302e020100300506032b6570042204209d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
    "hex",
  ),
  type: "pkcs8",
  format: "der",
});
const publicKey = createPublicKey(privateKey);
const payload = JSON.parse(CANONICAL) as SubmissionReceiptPayloadV4;
const edit = (change: Record<string, unknown>) => ({ ...payload, ...change });
const signed = (change: Record<string, unknown> = {}) => ({
  payload,
  payloadDigestSha256: DIGEST,
  signature: {
    algorithm: "Ed25519",
    keyId: "synthetic-test-key",
    keyVersion: "1",
    signatureEncoding: "raw",
    signatureBase64Url: Buffer.from(SIGNATURE, "hex").toString("base64url"),
  },
  ...change,
});

describe("submission receipt v4: the continuity of the record is not confirmed (R-203)", () => {
  it("matches the independent canonical/digest/RAW61B/signature vector", async () => {
    const result = await digestSubmissionReceiptPayloadV4(payload);
    expect(result.canonical).toBe(CANONICAL);
    expect(result.sha256).toBe(DIGEST);
    expect(Buffer.from(result.signingInput).toString("hex")).toBe(INPUT);
    expect(result.signingInput.byteLength).toBe(SUBMISSION_RECEIPT_V4_SIGNING_INPUT_BYTES);
    expect(sign(null, result.signingInput, privateKey).toString("hex")).toBe(SIGNATURE);
  });

  it("separates v4 from the other versions and the bare digest", () => {
    const bytes = Buffer.from(SIGNATURE, "hex");
    const digest = Buffer.from(DIGEST, "hex");
    for (const version of ["v1", "v2", "v3"])
      expect(
        verify(
          null,
          Buffer.concat([Buffer.from(`ductus-submission-receipt-${version}\n`), digest]),
          publicKey,
          bytes,
        ),
      ).toBe(false);
    expect(verify(null, digest, publicKey, bytes)).toBe(false);
    expect(isSubmissionReceiptPayloadV2(payload)).toBe(false);
    expect(isSubmissionReceiptPayloadV3(payload)).toBe(false);
  });

  it("requires every one of the fifteen fields and no other", () => {
    expect(Object.keys(payload)).toHaveLength(15);
    for (const name of Object.keys(payload)) {
      const missing = { ...payload } as Record<string, unknown>;
      delete missing[name];
      expect(isSubmissionReceiptPayloadV4(missing), name).toBe(false);
    }
    expect(isSubmissionReceiptPayloadV4(edit({ extra: true }))).toBe(false);
  });

  it.each<[string, Record<string, unknown>]>([
    ["a head of the record, which nobody established", { evidenceHeadSegmentHash: "a".repeat(64) }],
    ["an unbroken record", { evidenceRecord: "continuous" }],
    ["an established gap", { evidenceRecord: "with_gaps" }],
    ["the schema of v2", { receiptSchema: "ductus-submission-receipt-v2" }],
    ["a deadline flag that the times refute", { afterDeadline: true }],
    ["a signature before the submission", { signedAt: "2026-11-02T10:58:00.123455Z" }],
    ["a malformed digest of the text", { artifactSha256: "b".repeat(63) }],
  ])("refuses %s", async (_name, change) => {
    expect(isSubmissionReceiptPayloadV4(edit(change))).toBe(false);
    await expect(
      digestSubmissionReceiptPayloadV4(edit(change) as SubmissionReceiptPayloadV4),
    ).rejects.toThrow("not a v4 payload");
  });

  it("refuses an accessor without invoking it", () => {
    let calls = 0;
    const getter = Object.defineProperty({ ...payload }, "revision", {
      get: () => {
        calls++;
        return 7;
      },
      enumerable: true,
    });
    expect(isSubmissionReceiptPayloadV4(getter)).toBe(false);
    expect(calls).toBe(0);
  });

  it("checks the signed envelope shape", () => {
    expect(isSignedSubmissionReceiptV4(signed())).toBe(true);
    expect(isSignedSubmissionReceiptV4(signed({ extra: true }))).toBe(false);
    expect(isSignedSubmissionReceiptV4(signed({ payloadDigestSha256: "invalid" }))).toBe(false);
    expect(isSignedSubmissionReceiptV4(signed({ signature: null }))).toBe(false);
    expect(
      isSignedSubmissionReceiptV4(signed({ payload: edit({ evidenceRecord: "continuous" }) })),
    ).toBe(false);
  });
});
