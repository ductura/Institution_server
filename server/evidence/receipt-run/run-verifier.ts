import { constants } from "node:crypto";

import {
  hasCanonicalEd25519Scalar,
  isSoundEd25519Point,
  judgeSignedEvidenceReceiptV2,
  verifySignedEvidenceReceiptV2,
} from "../../domain/index.ts";

/** The check of one signed receipt v2, as `verifySignedEvidenceReceiptV2` makes it. */
export type EvidenceReceiptVerifier = typeof verifySignedEvidenceReceiptV2;

/** More keys than one work ever names; past it a key is judged each time again. */
const MAX_REMEMBERED_KEYS = 256;

/**
 * The check of many receipts in one pass on the server (IP-17 C). The answer
 * and its reason are those of `verifySignedEvidenceReceiptV2` for every input;
 * only the arithmetic on the points differs:
 *
 * - The point of a key is judged once and only a sound one is remembered, by
 *   its 32 bytes. Which key it is, its domain, purpose, validity and
 *   revocation are read from the given list for every receipt.
 * - `R` is not judged ahead of the signature. The Ed25519 of OpenSSL works out
 *   `[S]B - [h]A` and compares its canonical encoding with the 32 bytes of `R`.
 *   Where the key `A` is sound that point is in the prime-order subgroup, so a
 *   signature it confirms has a sound `R` in its one spelling, or the identity,
 *   which is refused here by its bytes: versions of the runtime differ on it.
 * - Any answer but `ok` is thrown away and the full check answers instead, so
 *   a refusal is always its own, in its order of reasons.
 *
 * A runtime that is not on OpenSSL gets the full check. The offline check and
 * the client never come here.
 */
export function createReceiptRunVerifier(
  openssl: number | undefined = constants.OPENSSL_VERSION_NUMBER,
): EvidenceReceiptVerifier {
  if (!openssl) return verifySignedEvidenceReceiptV2;
  const soundKeys = new Set<string>();
  const points = {
    signature: (signature: Uint8Array) =>
      hasCanonicalEd25519Scalar(signature) && !isIdentityEncoding(signature.subarray(0, 32)),
    key: (point: Uint8Array) => {
      const id = Buffer.from(point).toString("hex");
      if (soundKeys.has(id)) return true;
      if (!isSoundEd25519Point(point)) return false;
      if (soundKeys.size < MAX_REMEMBERED_KEYS) soundKeys.add(id);
      return true;
    },
  };
  return async (signedReceipt, expected, trustedKeys) => {
    const quick = await judgeSignedEvidenceReceiptV2(signedReceipt, expected, trustedKeys, points);
    return quick.ok ? quick : verifySignedEvidenceReceiptV2(signedReceipt, expected, trustedKeys);
  };
}

function isIdentityEncoding(point: Uint8Array): boolean {
  return point.every((byte, index) => byte === (index === 0 ? 1 : 0));
}
