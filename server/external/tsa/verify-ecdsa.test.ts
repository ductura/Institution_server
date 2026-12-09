// ZEL-SRV-TSA-SVOJSTVO: the ECDSA integers of a signature must lie in
// [1, n - 1] of the signing key's curve. WebCrypto reads r and s by their last
// bytes, so a leading 0x00 changed to 0x37 (CI seed 680372265, counterexample
// [609221184, 55]) gave a larger integer that still verified, and the path came
// back with other certificate bytes.
import { generateKeyPairSync, sign } from "node:crypto";

import * as pkijs from "pkijs";
import { describe, expect, it } from "vitest";

import { curveOrder, strictEcdsaSignature } from "./verify.ts";

const keyInfo = (der: Buffer) => pkijs.PublicKeyInfo.fromBER(new Uint8Array(der));
const keyOf = (namedCurve: string) =>
  generateKeyPairSync("ec", {
    namedCurve,
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
const CURVES = [
  ["P-256", 256],
  ["P-384", 384],
  ["P-521", 521],
] as const;

/** A DER INTEGER of `value`: minimal, with a 0x00 lead when the top bit is set. */
function integer(value: bigint): Buffer {
  let hex = value.toString(16);
  if (hex.length % 2 === 1) hex = `0${hex}`;
  let body = Buffer.from(hex, "hex");
  if ((body[0] ?? 0) >= 0x80) body = Buffer.concat([Buffer.from([0]), body]);
  return Buffer.concat([Buffer.from([0x02, body.length]), body]);
}
function signature(r: bigint, s: bigint): Uint8Array {
  const body = Buffer.concat([integer(r), integer(s)]);
  const head = body.length < 0x80 ? [0x30, body.length] : [0x30, 0x81, body.length];
  return new Uint8Array(Buffer.concat([Buffer.from(head), body]));
}

describe("curveOrder", () => {
  it.each(CURVES)("knows %s, an order of %i bits", (curve, bits) => {
    const order = curveOrder(keyInfo(keyOf(curve).publicKey));
    expect(order?.toString(2)).toHaveLength(bits);
  });

  it("has none for a key that is not EC", () => {
    const { publicKey } = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "der" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    expect(curveOrder(keyInfo(publicKey))).toBeNull();
  });
});

describe("strictEcdsaSignature", () => {
  it.each(CURVES)("takes real %s signatures", (curve) => {
    const { publicKey, privateKey } = keyOf(curve);
    const order = curveOrder(keyInfo(publicKey));
    for (let i = 0; i < 20; i++) {
      const bytes = sign("sha256", Buffer.from(`izmisljeno-${i}`), {
        key: privateKey,
        dsaEncoding: "der",
      });
      expect(strictEcdsaSignature(new Uint8Array(bytes), order)).toBe(true);
    }
  });

  const P256 = curveOrder(keyInfo(keyOf("P-256").publicKey)) ?? 0n;

  it.each([
    ["r = 1 and s = n - 1", 1n, P256 - 1n, true],
    ["r = n", P256, 1n, false],
    ["s = n", 1n, P256, false],
    ["r = 0", 0n, 1n, false],
    ["s above n", 1n, P256 + 5n, false],
    ["s with the 0x00 lead changed to 0x37", 1n, (0x37n << 256n) | (P256 - 1n), false],
  ] as const)("%s", (_name, r, s, ok) => {
    expect(strictEcdsaSignature(signature(r, s), P256)).toBe(ok);
  });

  it("refuses any signature without a known curve", () => {
    expect(strictEcdsaSignature(signature(1n, 1n), null)).toBe(false);
  });
});
