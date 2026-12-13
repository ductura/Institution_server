import { createDecipheriv, createECDH, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { encryptPushPayload, MAX_PUSH_PLAINTEXT_BYTES } from "./index.ts";
import { makeKeyPair } from "./test-keys.ts";

const b64 = (value: string) => new Uint8Array(Buffer.from(value, "base64url"));

// RFC 8291 Appendix A.
const AUTH = "BTBZMqHH6r4Tts7J_aSIgg";
const UA_PUBLIC =
  "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const AS_PRIVATE = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw";
const AS_PUBLIC =
  "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
const SALT = "DGv6ra1nlYgDCS1FRnbzlw";
const EXPECTED =
  "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN";
const PLAINTEXT = "When I grow up, I want to be a watermelon";

const hmac = (key: Uint8Array, ...parts: Uint8Array[]) => {
  const h = createHmac("sha256", key);
  for (const part of parts) h.update(part);
  return h.digest();
};

// Test-only decryption by the user agent (RFC 8291 §3.4 mirrored).
function decrypt(body: Uint8Array, uaPrivate: Uint8Array, uaPublic: Uint8Array, auth: Uint8Array) {
  const buf = Buffer.from(body);
  const salt = buf.subarray(0, 16);
  const idlen = buf[20] ?? 0;
  const asPublic = buf.subarray(21, 21 + idlen);
  const ciphertext = buf.subarray(21 + idlen);
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(uaPrivate);
  const secret = ecdh.computeSecret(asPublic);
  const ikm = hmac(
    hmac(auth, secret),
    Buffer.from("WebPush: info\0"),
    uaPublic,
    asPublic,
    Buffer.from([1]),
  );
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0"), Buffer.from([1])).subarray(
    0,
    16,
  );
  const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0"), Buffer.from([1])).subarray(
    0,
    12,
  );
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));
  const padded = Buffer.concat([
    decipher.update(ciphertext.subarray(0, ciphertext.length - 16)),
    decipher.final(),
  ]);
  expect(padded[padded.length - 1]).toBe(2);
  return padded.subarray(0, padded.length - 1);
}

describe("encryptPushPayload", () => {
  it("reproduces RFC 8291 Appendix A", () => {
    const out = encryptPushPayload({
      plaintext: new TextEncoder().encode(PLAINTEXT),
      p256dh: UA_PUBLIC,
      auth: AUTH,
      salt: b64(SALT),
      serverKeys: { privateKey: b64(AS_PRIVATE), publicKey: b64(AS_PUBLIC) },
    });
    expect(Buffer.from(out).toString("base64url")).toBe(EXPECTED);
  });

  it("round-trips with fresh random salt and server keys", () => {
    const ua = makeKeyPair();
    const auth = Buffer.alloc(16, 9);
    const args = {
      plaintext: new TextEncoder().encode('{"v":1}'),
      p256dh: ua.publicKey.toString("base64url"),
      auth: auth.toString("base64url"),
    };
    const a = encryptPushPayload(args);
    const b = encryptPushPayload(args);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
    expect(Buffer.from(decrypt(a, ua.privateKey, ua.publicKey, auth)).toString()).toBe('{"v":1}');
    expect(a.length).toBe(86 + 7 + 1 + 16);
  });

  it("does not decrypt with a different auth secret", () => {
    const ua = makeKeyPair();
    const out = encryptPushPayload({
      plaintext: new TextEncoder().encode("secret"),
      p256dh: ua.publicKey.toString("base64url"),
      auth: Buffer.alloc(16, 1).toString("base64url"),
    });
    expect(() => decrypt(out, ua.privateKey, ua.publicKey, Buffer.alloc(16, 2))).toThrow();
  });

  it("accepts the largest plaintext and refuses a larger one", () => {
    const ua = makeKeyPair();
    const common = {
      p256dh: ua.publicKey.toString("base64url"),
      auth: Buffer.alloc(16).toString("base64url"),
    };
    expect(
      encryptPushPayload({ ...common, plaintext: new Uint8Array(MAX_PUSH_PLAINTEXT_BYTES) }).length,
    ).toBe(4096);
    expect(() =>
      encryptPushPayload({ ...common, plaintext: new Uint8Array(MAX_PUSH_PLAINTEXT_BYTES + 1) }),
    ).toThrow(RangeError);
  });

  it("refuses bad keys, auth and salt", () => {
    const ua = makeKeyPair();
    const p256dh = ua.publicKey.toString("base64url");
    const auth = Buffer.alloc(16).toString("base64url");
    const plaintext = new Uint8Array(1);
    expect(() => encryptPushPayload({ plaintext, p256dh: "AAAA", auth })).toThrow(RangeError);
    expect(() => encryptPushPayload({ plaintext, p256dh, auth: "AAAA" })).toThrow(RangeError);
    expect(() => encryptPushPayload({ plaintext, p256dh, auth, salt: new Uint8Array(8) })).toThrow(
      RangeError,
    );
  });
});
