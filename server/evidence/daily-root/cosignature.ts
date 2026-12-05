// EVID-JAVNO-SIDRO: witness cosignatures of the daily checkpoint note
// (C2SP tlog-cosignature, `cosignature/v1`). A witness signs, with its own
// Ed25519 key, the message
//
//   cosignature/v1 LF "time " <seconds since the epoch, decimal> LF <note text>
//
// where the note text is the three checkpoint lines, final LF included. Its
// signature line has the witness's name and base64(keyID ‖ time ‖ signature):
// the key ID is SHA-256(UTF-8(name) ‖ LF ‖ 0x04 ‖ key32)[:4], the time is 8
// bytes big-endian and the signature 64 bytes. The witness's verifier key is
// written as the signed-note vkey `<name>+<key ID hex>+base64(0x04 ‖ key32)`.
//
// Pure: no I/O, no clock. Nothing in a line is trusted before its signature
// verifies under a key the caller gives apart from the note.
import { createHash, createPublicKey, verify } from "node:crypto";

import { isCanonicalEd25519Signature, isSoundEd25519Point, sameBytes } from "../../domain/index.ts";

import {
  CHECKPOINT_NOTE_KEY_ID_BYTES,
  isCheckpointOrigin,
  type CheckpointNoteSignature,
} from "./checkpoint-note.ts";

/** The signature type byte of `cosignature/v1` (C2SP signed-note). */
export const COSIGNATURE_V1_TYPE = 0x04;
/** The bytes after the key ID in a cosignature line: 8 bytes of time, 64 of signature. */
export const COSIGNATURE_V1_BYTES = 8 + 64;
/** The longest witness name read from a verifier key. */
export const MAX_WITNESS_NAME_BYTES = 256;

const ED25519_SPKI_PREFIX = Uint8Array.from([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
]);
const KEY_ID_HEX = /^[0-9a-f]{8}$/u;
const STANDARD_BASE64 = /^[A-Za-z0-9+/]*={0,2}$/u;

const encoder = new TextEncoder();

/** A witness the operator trusts: its name and raw 32-byte Ed25519 key. */
export type WitnessKey = { name: string; publicKey: Uint8Array };

export type CosignatureProblem =
  | "key_invalid"
  | "name_mismatch"
  | "key_id_mismatch"
  | "cosignature_malformed"
  | "signature_invalid";

export type CosignatureVerification =
  { ok: true; time: number } | { ok: false; problem: CosignatureProblem };

/** The C2SP key ID of a cosignature/v1 key: SHA-256(UTF-8(name) ‖ LF ‖ 0x04 ‖ key32)[:4]. */
export function cosignatureKeyId(name: string, publicKey: Uint8Array): Uint8Array {
  if (!isCheckpointOrigin(name)) throw new TypeError("cosignature: key name is not valid");
  if (publicKey.byteLength !== 32) throw new TypeError("cosignature: key is not 32 bytes");
  const digest = createHash("sha256")
    .update(encoder.encode(`${name}\n`))
    .update(Uint8Array.of(COSIGNATURE_V1_TYPE))
    .update(publicKey)
    .digest();
  return new Uint8Array(digest.subarray(0, CHECKPOINT_NOTE_KEY_ID_BYTES));
}

/** The exact bytes a witness signs for `text` at `time` (seconds). */
export function cosignatureMessage(text: string, time: number): Uint8Array {
  if (!Number.isSafeInteger(time) || time < 0)
    throw new TypeError("cosignature: time is not a non-negative integer");
  return encoder.encode(`cosignature/v1\ntime ${time}\n${text}`);
}

function isWitnessName(value: string): boolean {
  return isCheckpointOrigin(value) && encoder.encode(value).byteLength <= MAX_WITNESS_NAME_BYTES;
}

/**
 * The witness of a signed-note verifier key `<name>+<key ID hex>+base64(0x04 ‖ key32)`,
 * or null for any other shape, another signature type, a key that is not a
 * sound Ed25519 point or a key ID that is not the one the name and key give.
 */
export function parseWitnessVerifierKey(vkey: unknown): WitnessKey | null {
  if (typeof vkey !== "string" || vkey.length > MAX_WITNESS_NAME_BYTES + 64) return null;
  // The key's base64 may itself hold `+`: only the first two separate fields.
  const first = vkey.indexOf("+");
  const second = first < 0 ? -1 : vkey.indexOf("+", first + 1);
  if (second < 0) return null;
  const name = vkey.slice(0, first);
  const keyIdHex = vkey.slice(first + 1, second);
  const encoded = vkey.slice(second + 1);
  if (!isWitnessName(name) || !KEY_ID_HEX.test(keyIdHex)) return null;
  if (!STANDARD_BASE64.test(encoded) || encoded.length % 4 !== 0) return null;
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded || bytes.byteLength !== 33) return null;
  if (bytes[0] !== COSIGNATURE_V1_TYPE) return null;
  const publicKey = new Uint8Array(bytes.subarray(1));
  if (!isSoundEd25519Point(publicKey)) return null;
  const keyId = cosignatureKeyId(name, publicKey);
  if (Buffer.from(keyId).toString("hex") !== keyIdHex) return null;
  return { name, publicKey };
}

/** The verifier key of a witness, the inverse of parseWitnessVerifierKey. */
export function witnessVerifierKey(witness: WitnessKey): string {
  const keyId = Buffer.from(cosignatureKeyId(witness.name, witness.publicKey)).toString("hex");
  const typed = new Uint8Array(33);
  typed[0] = COSIGNATURE_V1_TYPE;
  typed.set(witness.publicKey, 1);
  return `${witness.name}+${keyId}+${Buffer.from(typed).toString("base64")}`;
}

/** The cosignature line of `witness`, LF included: `— <name> base64(keyID ‖ time ‖ signature)`. */
export function cosignatureLine(witness: WitnessKey, time: number, signature: Uint8Array): string {
  if (!Number.isSafeInteger(time) || time < 0)
    throw new TypeError("cosignature: time is not a non-negative integer");
  if (signature.byteLength !== 64) throw new TypeError("cosignature: signature is not 64 bytes");
  const joined = new Uint8Array(CHECKPOINT_NOTE_KEY_ID_BYTES + COSIGNATURE_V1_BYTES);
  joined.set(cosignatureKeyId(witness.name, witness.publicKey), 0);
  new DataView(joined.buffer).setBigUint64(CHECKPOINT_NOTE_KEY_ID_BYTES, BigInt(time));
  joined.set(signature, CHECKPOINT_NOTE_KEY_ID_BYTES + 8);
  return `— ${witness.name} ${Buffer.from(joined).toString("base64")}\n`;
}

/** Whether a read signature line names `witness` with its cosignature/v1 key ID. */
export function isCosignatureOf(line: CheckpointNoteSignature, witness: WitnessKey): boolean {
  return (
    line.name === witness.name &&
    witness.publicKey.byteLength === 32 &&
    sameBytes(line.keyId, cosignatureKeyId(witness.name, witness.publicKey))
  );
}

/**
 * Whether `line` (a parsed signature line) is a valid cosignature/v1 of the
 * note text `text` by `witness`. Returns the signed time in seconds.
 */
export function verifyCosignature(
  text: string,
  line: CheckpointNoteSignature,
  witness: WitnessKey,
): CosignatureVerification {
  const refuse = (problem: CosignatureProblem): CosignatureVerification => ({ ok: false, problem });
  if (
    !isWitnessName(witness.name) ||
    !(witness.publicKey instanceof Uint8Array) ||
    witness.publicKey.byteLength !== 32 ||
    !isSoundEd25519Point(witness.publicKey)
  )
    return refuse("key_invalid");
  if (line.name !== witness.name) return refuse("name_mismatch");
  if (!sameBytes(line.keyId, cosignatureKeyId(witness.name, witness.publicKey)))
    return refuse("key_id_mismatch");
  if (line.signature.byteLength !== COSIGNATURE_V1_BYTES) return refuse("cosignature_malformed");
  const time = Buffer.from(line.signature.subarray(0, 8)).readBigUInt64BE(0);
  if (time > BigInt(Number.MAX_SAFE_INTEGER)) return refuse("cosignature_malformed");
  const signature = line.signature.subarray(8);
  if (!isCanonicalEd25519Signature(signature)) return refuse("signature_invalid");
  let valid: boolean;
  try {
    const spki = new Uint8Array(ED25519_SPKI_PREFIX.length + 32);
    spki.set(ED25519_SPKI_PREFIX, 0);
    spki.set(witness.publicKey, ED25519_SPKI_PREFIX.length);
    const key = createPublicKey({ key: Buffer.from(spki), format: "der", type: "spki" });
    valid = verify(null, cosignatureMessage(text, Number(time)), key, signature);
  } catch {
    return refuse("signature_invalid");
  }
  return valid ? { ok: true, time: Number(time) } : refuse("signature_invalid");
}
