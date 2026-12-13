// SRV-PUSH: RFC 8291 message encryption with the RFC 8188 aes128gcm content
// coding, built on node:crypto only. One record, no extra padding.
import { createCipheriv, createECDH, createHmac, randomBytes } from "node:crypto";

import { decodeBase64Url } from "./base64url.ts";
import { isValidP256Point } from "./p256.ts";

const RECORD_SIZE = 4096;
/** Push services accept 4096 bytes of body: minus header (86), tag (16) and delimiter (1). */
export const MAX_PUSH_PLAINTEXT_BYTES = 3993;

export type EncryptPushPayloadInput = {
  readonly plaintext: Uint8Array;
  /** The user agent's public key, base64url (65 bytes). */
  readonly p256dh: string;
  /** The user agent's auth secret, base64url (16 bytes). */
  readonly auth: string;
  /** For deterministic tests only. */
  readonly salt?: Uint8Array;
  /** For deterministic tests only. */
  readonly serverKeys?: { readonly privateKey: Uint8Array; readonly publicKey: Uint8Array };
};

function hmac(key: Uint8Array, ...parts: Uint8Array[]): Buffer {
  const h = createHmac("sha256", key);
  for (const part of parts) h.update(part);
  return h.digest();
}

const text = (value: string): Buffer => Buffer.from(value, "utf8");
const NUL = Buffer.from([0]);
const ONE = Buffer.from([1]);

export function encryptPushPayload(input: EncryptPushPayloadInput): Uint8Array {
  if (input.plaintext.length > MAX_PUSH_PLAINTEXT_BYTES) {
    throw new RangeError("push plaintext is too large");
  }
  const uaPublic = decodeBase64Url(input.p256dh);
  if (uaPublic === undefined || !isValidP256Point(uaPublic)) {
    throw new RangeError("push p256dh is not a valid P-256 public key");
  }
  const authSecret = decodeBase64Url(input.auth);
  if (authSecret === undefined || authSecret.length !== 16) {
    throw new RangeError("push auth secret must be 16 bytes");
  }
  const salt = input.salt ?? randomBytes(16);
  if (salt.length !== 16) throw new RangeError("push salt must be 16 bytes");

  const ecdh = createECDH("prime256v1");
  let asPublic: Uint8Array;
  if (input.serverKeys === undefined) {
    ecdh.generateKeys();
    asPublic = ecdh.getPublicKey();
  } else {
    ecdh.setPrivateKey(input.serverKeys.privateKey);
    asPublic = input.serverKeys.publicKey;
  }
  if (asPublic.length !== 65) throw new RangeError("push server public key must be 65 bytes");

  const ecdhSecret = ecdh.computeSecret(uaPublic);
  const prkKey = hmac(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([text("WebPush: info"), NUL, uaPublic, asPublic]);
  const ikm = hmac(prkKey, keyInfo, ONE);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, text("Content-Encoding: aes128gcm"), NUL, ONE).subarray(0, 16);
  const nonce = hmac(prk, text("Content-Encoding: nonce"), NUL, ONE).subarray(0, 12);

  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([
    cipher.update(input.plaintext),
    cipher.update(Buffer.from([2])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);

  const header = Buffer.alloc(21);
  header.set(salt, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header[20] = 65;
  return new Uint8Array(Buffer.concat([header, asPublic, body]));
}
