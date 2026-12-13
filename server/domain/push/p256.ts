// SRV-PUSH: P-256 helpers shared by the push files.
import { createPublicKey } from "node:crypto";

import { encodeBase64Url } from "./base64url.ts";

/** True when the bytes are an uncompressed P-256 point (0x04 || X || Y) that lies on the curve. */
export function isValidP256Point(bytes: Uint8Array): boolean {
  if (bytes.length !== 65 || bytes[0] !== 0x04) return false;
  try {
    createPublicKey({
      key: {
        kty: "EC",
        crv: "P-256",
        x: encodeBase64Url(bytes.subarray(1, 33)),
        y: encodeBase64Url(bytes.subarray(33, 65)),
      },
      format: "jwk",
    });
    return true;
  } catch {
    return false;
  }
}
