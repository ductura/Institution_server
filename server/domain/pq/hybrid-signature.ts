// PQ-POTPISI (Daniel 4. 12. 2026.): the hybrid signature of a receipt or an
// evidence record, Ed25519 next to ML-DSA-65 (FIPS 204), so a receipt stays
// provable when Ed25519 falls to a quantum computer. `algorithm` is a list of
// every algorithm that must verify; a hybrid is valid only when all do (AND,
// never OR), so it is at least as strong as its strongest part.
//
// Backward compatibility: the Ed25519 part signs exactly the message a legacy
// receipt signs, byte for byte, and is the same envelope as the legacy
// `signature` field beside it. A verifier that knows only Ed25519 keeps
// working, and every receipt signed before the hybrid stays valid. The
// ML-DSA part signs the same message under a domain prefix that names the
// whole algorithm list, so it is no valid ML-DSA signature of any other
// protocol or of another list. The prefix is in the message itself, not in
// the FIPS 204 context string, because AWS KMS signs ML-DSA with an empty
// context only.
//
// Stripping the ML-DSA part leaves a legacy receipt; that cannot be avoided
// while legacy receipts are valid. `requireHybridFrom` in the policy closes
// it: a receipt signed at or after that instant without a hybrid is refused.
//
// Pure: Web Crypto of node:crypto only (ML-DSA in Node 24), no I/O.
// Nothing here throws; every fault is a code.
import { webcrypto } from "node:crypto";

import { hasOnlyKeys, isPlainObject } from "../json/index.ts";

import {
  canonicalizeJcs,
  ed25519KeyFromSpki,
  isCanonicalEd25519Signature,
  isPublicVerificationKey,
  isSignatureEnvelope,
  isSoundEd25519Point,
  type PublicVerificationKey,
  type SignatureEnvelope,
} from "../forensics/index.ts";

import { evidenceRecordInstantMs } from "./evidence-record-rfc4998.ts";

export const HYBRID_SIGNATURE_SCHEMA = "ductura-hybrid-signature-v1";
/** The one list of v1, in this order: the classical part first. */
export const HYBRID_SIGNATURE_ALGORITHMS = Object.freeze(["Ed25519", "ML-DSA-65"] as const);
export type HybridSignatureAlgorithm = (typeof HYBRID_SIGNATURE_ALGORITHMS)[number];

/** FIPS 204 ML-DSA-65: signature and public key sizes in bytes. */
export const ML_DSA_65_SIGNATURE_BYTES = 3309;
export const ML_DSA_65_PUBLIC_KEY_BYTES = 1952;
/** SPKI DER of an ML-DSA-65 key: id-ml-dsa-65 (2.16.840.1.101.3.4.3.18), no parameters (RFC 9881). */
const ML_DSA_65_SPKI_PREFIX = Uint8Array.from([
  0x30, 0x82, 0x07, 0xb2, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03,
  0x12, 0x03, 0x82, 0x07, 0xa1, 0x00,
]);
export const ML_DSA_65_SPKI_BYTES = ML_DSA_65_SPKI_PREFIX.length + ML_DSA_65_PUBLIC_KEY_BYTES;
const ED25519_SPKI_BYTES = 44;
const ED25519_SIGNATURE_BYTES = 64;

export type MlDsaSignatureEnvelope = {
  algorithm: "ML-DSA-65";
  keyId: string;
  keyVersion: string;
  signatureEncoding: "raw";
  signatureBase64Url: string;
};

export type MlDsaVerificationKey = {
  algorithm: "ML-DSA-65";
  keyId: string;
  keyVersion: string;
  encoding: "spki-der";
  keyBase64Url: string;
};

export type Ed25519SignatureEnvelope = SignatureEnvelope & { algorithm: "Ed25519" };

export type HybridSignatureV1 = {
  hybridSchema: typeof HYBRID_SIGNATURE_SCHEMA;
  algorithm: ["Ed25519", "ML-DSA-65"];
  components: [Ed25519SignatureEnvelope, MlDsaSignatureEnvelope];
};

const HYBRID_KEYS: ReadonlySet<string> = new Set(["hybridSchema", "algorithm", "components"]);
const ENVELOPE_KEYS: ReadonlySet<string> = new Set([
  "algorithm",
  "keyId",
  "keyVersion",
  "signatureEncoding",
  "signatureBase64Url",
]);
const KEY_KEYS: ReadonlySet<string> = new Set([
  "algorithm",
  "keyId",
  "keyVersion",
  "encoding",
  "keyBase64Url",
]);

const base64UrlLength = (bytes: number) => Math.ceil((bytes * 4) / 3);

function boundedText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max && value.trim().length > 0;
}

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Strict unpadded base64url of exactly `length` bytes, one spelling per byte string; else null. */
export function decodeExactBase64Url(
  text: unknown,
  length: number,
): Uint8Array<ArrayBuffer> | null {
  // The size is asked first, so a value of any other size is never decoded.
  if (typeof text !== "string" || text.length !== base64UrlLength(length)) return null;
  const bytes = new Uint8Array(length);
  let buffer = 0;
  let bits = 0;
  let at = 0;
  for (const char of text) {
    const value = BASE64URL_ALPHABET.indexOf(char);
    if (value < 0) return null;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[at++] = (buffer >> bits) & 0xff;
    }
    buffer &= (1 << bits) - 1;
  }
  // The bits left over must be zero: no second spelling of the same bytes.
  return at === length && buffer === 0 ? bytes : null;
}

export function isMlDsaSignatureEnvelope(value: unknown): value is MlDsaSignatureEnvelope {
  return (
    isPlainObject(value) &&
    hasOnlyKeys(value, ENVELOPE_KEYS) &&
    value.algorithm === "ML-DSA-65" &&
    boundedText(value.keyId, 2048) &&
    boundedText(value.keyVersion, 256) &&
    value.signatureEncoding === "raw" &&
    typeof value.signatureBase64Url === "string" &&
    value.signatureBase64Url.length === base64UrlLength(ML_DSA_65_SIGNATURE_BYTES) &&
    /^[A-Za-z0-9_-]+$/.test(value.signatureBase64Url)
  );
}

export function isMlDsaVerificationKey(value: unknown): value is MlDsaVerificationKey {
  return (
    isPlainObject(value) &&
    hasOnlyKeys(value, KEY_KEYS) &&
    value.algorithm === "ML-DSA-65" &&
    boundedText(value.keyId, 2048) &&
    boundedText(value.keyVersion, 256) &&
    value.encoding === "spki-der" &&
    typeof value.keyBase64Url === "string" &&
    value.keyBase64Url.length === base64UrlLength(ML_DSA_65_SPKI_BYTES) &&
    /^[A-Za-z0-9_-]+$/.test(value.keyBase64Url)
  );
}

function isEd25519Envelope(value: unknown): value is Ed25519SignatureEnvelope {
  return isSignatureEnvelope(value) && value.algorithm === "Ed25519";
}

/** The closed form of v1: the schema, the exact list and one part per algorithm, in its order. */
export function isHybridSignatureV1(value: unknown): value is HybridSignatureV1 {
  if (!isPlainObject(value) || !hasOnlyKeys(value, HYBRID_KEYS)) return false;
  const { hybridSchema, algorithm, components } = value;
  return (
    hybridSchema === HYBRID_SIGNATURE_SCHEMA &&
    Array.isArray(algorithm) &&
    algorithm.length === HYBRID_SIGNATURE_ALGORITHMS.length &&
    HYBRID_SIGNATURE_ALGORITHMS.every((name, index) => algorithm[index] === name) &&
    Array.isArray(components) &&
    components.length === 2 &&
    isEd25519Envelope(components[0]) &&
    isMlDsaSignatureEnvelope(components[1])
  );
}

const PQ_PREFIX = new TextEncoder().encode(
  `${HYBRID_SIGNATURE_SCHEMA}\n${canonicalizeJcs([...HYBRID_SIGNATURE_ALGORITHMS])}\n`,
);

/**
 * The bytes the ML-DSA part signs: `ductura-hybrid-signature-v1`, a newline,
 * the JCS of the algorithm list, a newline, then the message unchanged.
 */
export function hybridPqSigningInput(message: Uint8Array): Uint8Array<ArrayBuffer> {
  const input = new Uint8Array(PQ_PREFIX.byteLength + message.byteLength);
  input.set(PQ_PREFIX, 0);
  input.set(message, PQ_PREFIX.byteLength);
  return input;
}

/** The 1952 key bytes of an ML-DSA-65 SPKI, or null for anything else. */
export function mlDsa65KeyFromSpki(spki: Uint8Array): Uint8Array | null {
  return spki.byteLength === ML_DSA_65_SPKI_BYTES &&
    ML_DSA_65_SPKI_PREFIX.every((byte, index) => spki[index] === byte)
    ? spki.subarray(ML_DSA_65_SPKI_PREFIX.length)
    : null;
}

export type HybridSignatureProblem =
  | "malformed"
  | "key_mismatch"
  | "key_malformed"
  | "classical_invalid"
  | "pq_invalid"
  | "runtime_unavailable";

export type HybridSignatureVerification =
  | { ok: true; algorithms: readonly HybridSignatureAlgorithm[] }
  | { ok: false; problem: HybridSignatureProblem };

export type HybridVerificationKeys = {
  ed25519: PublicVerificationKey;
  mlDsa: MlDsaVerificationKey;
};

const refuse = (problem: HybridSignatureProblem): HybridSignatureVerification => ({
  ok: false,
  problem,
});

/** Web Crypto answers true, false, or the runtime could not run it (null). */
async function webCryptoVerify(
  name: "Ed25519" | "ML-DSA-65",
  format: "raw" | "spki",
  key: Uint8Array<ArrayBuffer>,
  signature: Uint8Array<ArrayBuffer>,
  message: Uint8Array<ArrayBuffer>,
): Promise<boolean | null> {
  try {
    const subtle = webcrypto.subtle;
    const imported = await subtle.importKey(format, key, { name }, false, ["verify"]);
    return (await subtle.verify({ name }, imported, signature, message)) === true;
  } catch {
    return null;
  }
}

/** One Ed25519 signature over `message`, judged as the receipt verifiers judge it. */
export async function verifyEd25519Part(
  message: Uint8Array,
  envelope: SignatureEnvelope,
  key: PublicVerificationKey,
): Promise<"valid" | "invalid" | "key_malformed" | "runtime_unavailable"> {
  if (!isEd25519Envelope(envelope) || key.algorithm !== "Ed25519") return "invalid";
  const spki = decodeExactBase64Url(key.keyBase64Url, ED25519_SPKI_BYTES);
  const point = spki === null ? null : ed25519KeyFromSpki(spki);
  // A small-order or unsound point verifies forgeries in some runtimes, so it
  // is judged here, never by the runtime (as evidence-receipt-verifier).
  if (point === null || !isSoundEd25519Point(point)) return "key_malformed";
  const signature = decodeExactBase64Url(envelope.signatureBase64Url, ED25519_SIGNATURE_BYTES);
  if (signature === null || !isCanonicalEd25519Signature(signature)) return "invalid";
  const valid = await webCryptoVerify("Ed25519", "raw", point.slice(), signature, message.slice());
  if (valid === null) return "runtime_unavailable";
  return valid ? "valid" : "invalid";
}

/** One ML-DSA-65 signature over the hybrid input of `message`. */
export async function verifyMlDsaPart(
  message: Uint8Array,
  envelope: MlDsaSignatureEnvelope,
  key: MlDsaVerificationKey,
): Promise<"valid" | "invalid" | "key_malformed" | "runtime_unavailable"> {
  if (!isMlDsaSignatureEnvelope(envelope) || !isMlDsaVerificationKey(key)) return "invalid";
  const spki = decodeExactBase64Url(key.keyBase64Url, ML_DSA_65_SPKI_BYTES);
  if (spki === null || mlDsa65KeyFromSpki(spki) === null) return "key_malformed";
  const signature = decodeExactBase64Url(envelope.signatureBase64Url, ML_DSA_65_SIGNATURE_BYTES);
  if (signature === null) return "invalid";
  const valid = await webCryptoVerify(
    "ML-DSA-65",
    "spki",
    spki,
    signature,
    hybridPqSigningInput(message),
  );
  if (valid === null) return "runtime_unavailable";
  return valid ? "valid" : "invalid";
}

const sameIdentity = (
  part: { keyId: string; keyVersion: string },
  key: { keyId: string; keyVersion: string },
) => part.keyId === key.keyId && part.keyVersion === key.keyVersion;

/**
 * A hybrid is valid only when every part verifies with the key it names.
 * The keys are the caller's choice (registry, validity at the signing
 * instant, revocation); here they must only be the ones the parts name.
 */
export async function verifyHybridSignature(
  message: Uint8Array,
  hybrid: unknown,
  keys: HybridVerificationKeys,
): Promise<HybridSignatureVerification> {
  if (!isHybridSignatureV1(hybrid)) return refuse("malformed");
  const [classical, pq] = hybrid.components;
  if (!isPublicVerificationKey(keys.ed25519) || !isMlDsaVerificationKey(keys.mlDsa)) {
    return refuse("key_malformed");
  }
  if (!sameIdentity(classical, keys.ed25519) || !sameIdentity(pq, keys.mlDsa)) {
    return refuse("key_mismatch");
  }
  const [first, second] = await Promise.all([
    verifyEd25519Part(message, classical, keys.ed25519),
    verifyMlDsaPart(message, pq, keys.mlDsa),
  ]);
  for (const [answer, invalid] of [
    [first, "classical_invalid"],
    [second, "pq_invalid"],
  ] as const) {
    if (answer === "runtime_unavailable") return refuse("runtime_unavailable");
    if (answer === "key_malformed") return refuse("key_malformed");
    if (answer !== "valid") return refuse(invalid);
  }
  return { ok: true, algorithms: HYBRID_SIGNATURE_ALGORITHMS };
}

export type ReceiptSignaturePolicy = {
  /**
   * ISO instant from which a receipt must carry a hybrid; null while hybrid
   * signing is not yet switched on everywhere (legacy alone is then valid).
   */
  requireHybridFrom: string | null;
};

export type ReceiptSignatureKeyLookup = {
  ed25519(keyId: string, keyVersion: string): PublicVerificationKey | null;
  mlDsa(keyId: string, keyVersion: string): MlDsaVerificationKey | null;
};

export type ReceiptSignatureProblem =
  HybridSignatureProblem | "hybrid_required" | "legacy_mismatch" | "key_unknown" | "policy_invalid";

export type ReceiptSignatureVerification =
  | { ok: true; algorithms: readonly HybridSignatureAlgorithm[] }
  | { ok: false; problem: ReceiptSignatureProblem };

/**
 * A UTC instant that names a real moment, in milliseconds, or null. The form
 * alone is not enough: Date.parse gives NaN for month 13, and every
 * comparison with NaN is false, which would open the policy (an impossible
 * `signedAt` or `requireHybridFrom` must never count as "before").
 */
const instantMs = (text: unknown): number | null =>
  typeof text === "string" && /\.\d{7,}Z$/.test(text) ? null : evidenceRecordInstantMs(text);

/**
 * The signatures of one receipt: the legacy Ed25519 `signature` and, when
 * present, the `hybridSignature` beside it. With a hybrid, its Ed25519 part
 * must be the legacy envelope itself and both parts must verify. Without
 * one, the legacy signature alone is valid only for a receipt signed before
 * `requireHybridFrom`.
 */
export async function verifyReceiptSignatures(
  input: {
    message: Uint8Array;
    signature: unknown;
    hybridSignature?: unknown;
    signedAt: string;
  },
  keys: ReceiptSignatureKeyLookup,
  policy: ReceiptSignaturePolicy,
): Promise<ReceiptSignatureVerification> {
  const { requireHybridFrom } = policy;
  const requiredFromMs = requireHybridFrom === null ? null : instantMs(requireHybridFrom);
  if (requireHybridFrom !== null && requiredFromMs === null) {
    return { ok: false, problem: "policy_invalid" };
  }
  const signedAtMs = instantMs(input.signedAt);
  if (signedAtMs === null || !isEd25519Envelope(input.signature)) {
    return { ok: false, problem: "malformed" };
  }
  const legacy = input.signature;
  if (input.hybridSignature === undefined) {
    if (requiredFromMs !== null && signedAtMs >= requiredFromMs) {
      return { ok: false, problem: "hybrid_required" };
    }
    const key = keys.ed25519(legacy.keyId, legacy.keyVersion);
    if (key === null) return { ok: false, problem: "key_unknown" };
    const answer = await verifyEd25519Part(input.message, legacy, key);
    if (answer === "valid") return { ok: true, algorithms: ["Ed25519"] };
    if (answer === "invalid") return { ok: false, problem: "classical_invalid" };
    return { ok: false, problem: answer };
  }
  if (!isHybridSignatureV1(input.hybridSignature)) return { ok: false, problem: "malformed" };
  const [classical, pq] = input.hybridSignature.components;
  if (canonicalizeJcs(classical) !== canonicalizeJcs(legacy)) {
    return { ok: false, problem: "legacy_mismatch" };
  }
  const ed25519 = keys.ed25519(classical.keyId, classical.keyVersion);
  const mlDsa = keys.mlDsa(pq.keyId, pq.keyVersion);
  if (ed25519 === null || mlDsa === null) return { ok: false, problem: "key_unknown" };
  return verifyHybridSignature(input.message, input.hybridSignature, { ed25519, mlDsa });
}
