// SRV-PUSH: RFC 8292 VAPID. The keys are the owner's secrets (environment, never
// the repo). A parsed key set never exposes the private key: it is kept in a
// module-private WeakMap, so JSON.stringify and logging cannot leak it.
import { createECDH, createPrivateKey, sign } from "node:crypto";

import { decodeBase64Url, encodeBase64Url } from "./base64url.ts";
import { isValidP256Point } from "./p256.ts";

const MAX_TTL_SECONDS = 12 * 60 * 60;
const MAIL = /^mailto:[^\s@:/?#]+@[^\s@:/?#]+\.[^\s@:/?#]+$/u;

export type VapidKeys = {
  readonly publicKey: string;
  readonly subject: string;
};

export type VapidKeysResult =
  | { readonly ok: true; readonly keys: VapidKeys }
  | { readonly ok: false; readonly problems: readonly string[] };

const PRIVATE_KEYS = new WeakMap<object, Uint8Array>();

function subjectValid(subject: string): boolean {
  if (MAIL.test(subject)) return true;
  try {
    const url = new URL(subject);
    return url.protocol === "https:" && url.hostname !== "" && url.username === "";
  } catch {
    return false;
  }
}

/** Reads the three environment values; the problems name the variable, never the value. */
export function parseVapidKeys(input: {
  publicKey?: string | undefined;
  privateKey?: string | undefined;
  subject?: string | undefined;
}): VapidKeysResult {
  const problems: string[] = [];
  const { publicKey, privateKey, subject } = input;

  let publicBytes: Uint8Array | undefined;
  if (publicKey === undefined || publicKey === "") {
    problems.push("PUSH_VAPID_PUBLIC_KEY is missing");
  } else {
    publicBytes = decodeBase64Url(publicKey);
    if (publicBytes === undefined || !isValidP256Point(publicBytes)) {
      problems.push("PUSH_VAPID_PUBLIC_KEY is not a base64url uncompressed P-256 point");
      publicBytes = undefined;
    }
  }

  let privateBytes: Uint8Array | undefined;
  if (privateKey === undefined || privateKey === "") {
    problems.push("PUSH_VAPID_PRIVATE_KEY is missing");
  } else {
    privateBytes = decodeBase64Url(privateKey);
    if (privateBytes === undefined || privateBytes.length !== 32) {
      problems.push("PUSH_VAPID_PRIVATE_KEY is not a base64url 32-byte value");
      privateBytes = undefined;
    }
  }

  if (subject === undefined || subject === "") {
    problems.push("PUSH_VAPID_SUBJECT is missing");
  } else if (!subjectValid(subject)) {
    problems.push("PUSH_VAPID_SUBJECT must be a mailto: address or an https: URL");
  }

  if (publicBytes !== undefined && privateBytes !== undefined) {
    try {
      const ecdh = createECDH("prime256v1");
      ecdh.setPrivateKey(privateBytes);
      if (!Buffer.from(ecdh.getPublicKey()).equals(publicBytes)) {
        problems.push("PUSH_VAPID_PUBLIC_KEY and PUSH_VAPID_PRIVATE_KEY are not a pair");
      }
    } catch {
      problems.push("PUSH_VAPID_PRIVATE_KEY is not a valid P-256 private key");
    }
  }

  if (problems.length > 0 || publicKey === undefined || subject === undefined) {
    return { ok: false, problems };
  }
  if (privateBytes === undefined) return { ok: false, problems };
  const keys: VapidKeys = Object.freeze({ publicKey, subject });
  PRIVATE_KEYS.set(keys, privateBytes);
  return { ok: true, keys };
}

const json = (value: unknown): string => encodeBase64Url(Buffer.from(JSON.stringify(value)));

/** The Authorization header value for one push request: `vapid t=<jwt>, k=<public key>`. */
export function vapidAuthorization(input: {
  keys: VapidKeys;
  endpoint: string;
  now: Date;
  ttlSeconds?: number;
}): string {
  const privateBytes = PRIVATE_KEYS.get(input.keys);
  const publicBytes = decodeBase64Url(input.keys.publicKey);
  if (privateBytes === undefined || publicBytes === undefined) {
    throw new TypeError("keys were not produced by parseVapidKeys");
  }
  const requested = input.ttlSeconds;
  const ttl =
    requested !== undefined && Number.isFinite(requested) && requested > 0
      ? Math.min(Math.floor(requested), MAX_TTL_SECONDS)
      : MAX_TTL_SECONDS;
  const claims = {
    aud: new URL(input.endpoint).origin,
    exp: Math.floor(input.now.getTime() / 1000) + ttl,
    sub: input.keys.subject,
  };
  const data = `${json({ typ: "JWT", alg: "ES256" })}.${json(claims)}`;
  const key = createPrivateKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: encodeBase64Url(publicBytes.subarray(1, 33)),
      y: encodeBase64Url(publicBytes.subarray(33, 65)),
      d: encodeBase64Url(privateBytes),
    },
    format: "jwk",
  });
  const signature = sign("sha256", Buffer.from(data), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${data}.${encodeBase64Url(signature)}, k=${input.keys.publicKey}`;
}
