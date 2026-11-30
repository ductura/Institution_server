// Signed client address from the web server's hop (SRV-IP-LANAC, Ductus#2063
// c.7281319823; wire details c.7281379758, the same in WEB-IP-LANAC). The
// web server sends the address of its own client in x-ductura-client-ip with
// x-ductura-client-ip-ts (unix seconds) and x-ductura-client-ip-sig =
// base64url(HMAC-SHA256(key, "v1|address|ts|METHOD|path"))). The key is
// DUCTURA_EDGE_IP_KEY: one or two keys separated by a comma, so a key can be
// rotated; each key is the UTF-8 bytes of its trimmed text, at least 32 bytes,
// never decoded from hex or base64 (as WEB-IP-LANAC reads it, c.7281487473).
// This file only knows keys and signatures; client-ip.ts decides when the
// headers count. No key, header or signature
// is ever logged, and nothing here throws on input from the network.
import { createHmac, timingSafeEqual } from "node:crypto";

/** Parsed DUCTURA_EDGE_IP_KEY; empty means the signed headers are never read. */
export type EdgeIpKeys = readonly Buffer[];

export const NO_EDGE_IP_KEYS: EdgeIpKeys = Object.freeze([]);
export const EDGE_IP_VERSION = "v1";
/** The shortest key, in UTF-8 bytes of its text. */
export const MIN_EDGE_IP_KEY_BYTES = 32;
/** The current key and the one it replaces; never more. */
export const MAX_EDGE_IP_KEYS = 2;
/** A signed timestamp further than this from the server's clock is refused. */
export const EDGE_IP_MAX_SKEW_SECONDS = 60;
export const EDGE_IP_HEADERS = Object.freeze({
  address: "x-ductura-client-ip",
  timestamp: "x-ductura-client-ip-ts",
  signature: "x-ductura-client-ip-sig",
} as const);

/** 32 bytes of HMAC-SHA256 in base64url without padding. */
const SIGNATURE_RE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u;

/**
 * DUCTURA_EDGE_IP_KEY: unset or blank is the empty list; null means the value
 * is unusable (the server refuses to start): an entry shorter than 32 UTF-8
 * bytes (an empty one included), the same key twice, or more than two entries.
 */
export function parseEdgeIpKeys(text: string | undefined): EdgeIpKeys | null {
  if (text === undefined || text.trim() === "") return NO_EDGE_IP_KEYS;
  const entries = text.split(",").map((entry) => entry.trim());
  if (entries.length > MAX_EDGE_IP_KEYS) return null;
  const keys = entries.map((entry) => Buffer.from(entry, "utf8"));
  if (keys.some((key) => key.length < MIN_EDGE_IP_KEY_BYTES)) return null;
  if (keys.length === 2 && keys[0]?.equals(keys[1] ?? Buffer.alloc(0))) return null;
  return Object.freeze(keys);
}

/** The signed text: version, address, unix seconds, method and path, separated by "|". */
export function edgeIpMessage(address: string, timestamp: string, method: string, path: string) {
  return [EDGE_IP_VERSION, address, timestamp, method, path].join("|");
}

/** base64url(HMAC-SHA256(key, message)), the value of x-ductura-client-ip-sig. */
export function signEdgeIp(key: Buffer, message: string): string {
  return createHmac("sha256", key).update(message, "utf8").digest("base64url");
}

/**
 * Does the signature match the message under one of the keys? Every key is
 * tried and compared in constant time, so the answer takes the same time
 * whichever key (if any) matched.
 */
export function edgeIpSignatureValid(keys: EdgeIpKeys, message: string, signature: string) {
  if (keys.length === 0 || !SIGNATURE_RE.test(signature)) return false;
  const given = Buffer.from(signature, "base64url");
  let valid = false;
  for (const key of keys) {
    const expected = createHmac("sha256", key).update(message, "utf8").digest();
    valid = timingSafeEqual(expected, given) || valid;
  }
  return valid;
}
