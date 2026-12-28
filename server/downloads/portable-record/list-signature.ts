// R-25: the signature over the list of files of a portable record v2, checked
// the same way by the builder before the ZIP leaves and by the offline check.
// Only a plain Ed25519 key and signature are taken: the receipt's own form.
import { createPublicKey, verify } from "node:crypto";

import {
  hasOnlyKeys,
  isPlainObject,
  isPublicVerificationKey,
  isSignatureEnvelope,
} from "../../domain/index.ts";

import {
  listSigningInput,
  PORTABLE_RECORD_LIST_SCHEMA,
  type PortableRecordListSignature,
} from "./format.ts";

const KEYS = new Set(["schema", "key", "signature"]);

/** The value of potpis-popisa.json, or null for any other shape. */
export function readListSignature(value: unknown): PortableRecordListSignature | null {
  if (!isPlainObject(value) || !hasOnlyKeys(value, KEYS)) return null;
  const { schema, key, signature } = value;
  if (schema !== PORTABLE_RECORD_LIST_SCHEMA) return null;
  if (!isPublicVerificationKey(key) || !isSignatureEnvelope(signature)) return null;
  if (key.algorithm !== "Ed25519" || signature.algorithm !== "Ed25519") return null;
  if (signature.signatureEncoding !== "raw") return null;
  if (key.keyId !== signature.keyId || key.keyVersion !== signature.keyVersion) return null;
  return { schema, key, signature };
}

/** Whether the signature is the key's own over exactly these bytes of the manifest. */
export function listSignatureHolds(
  manifest: Uint8Array,
  { key, signature }: PortableRecordListSignature,
): boolean {
  const der = Buffer.from(key.keyBase64Url, "base64url");
  const bytes = Buffer.from(signature.signatureBase64Url, "base64url");
  if (bytes.byteLength !== 64 || bytes.toString("base64url") !== signature.signatureBase64Url) {
    return false;
  }
  if (der.toString("base64url") !== key.keyBase64Url) return false;
  try {
    const publicKey = createPublicKey({ key: der, format: "der", type: "spki" });
    if (publicKey.asymmetricKeyType !== "ed25519") return false;
    return verify(null, listSigningInput(manifest), publicKey, bytes);
  } catch {
    return false;
  }
}
