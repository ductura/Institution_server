// The signed checkpoint note of an evidence log (M3.9-P05; D-93; Ductus ADR
// 2026-11-02-dnevnik-potvrda-po-domeni §3 t. 4 and §5 t. 4; C2SP
// tlog-checkpoint and signed-note). The text of the note is exactly three
// lines, each ending in LF, with no extension lines:
//
//   <origin>
//   <tree size, decimal, no leading zeros>
//   <root, standard base64 with padding>
//
// The key signs the exact UTF-8 bytes of that text, final LF included, with
// pure Ed25519: no context prefix and no pre-hash (unlike D-92). One empty
// line follows the text, then one signature line per key:
// `— <name> base64(keyID ‖ signature)` LF, where the dash is U+2014, the name
// is the origin and keyID = SHA-256(UTF-8(name) ‖ 0x0A ‖ 0x01 ‖ key32)[:4].
// A text longer than 4096 bytes is refused before anything is signed.
//
// Pure apart from node:crypto: no I/O, no clock. The check answers ok or a
// closed code and never puts an input value into its answer.
import { createHash, createPublicKey, verify } from "node:crypto";

import {
  decodeStrictUtf8,
  isCanonicalEd25519Signature,
  isSoundEd25519Point,
  sameBytes,
} from "../../domain/index.ts";

/** The longest note text (origin, size and root lines) that is signed (ADR §5 t. 4). */
export const CHECKPOINT_NOTE_MAX_TEXT_BYTES = 4096;
/** The most signature lines a note may carry; two during a key rotation (ADR §11, O4). */
export const CHECKPOINT_NOTE_MAX_SIGNATURES = 16;
/** The byte length of a C2SP key ID. */
export const CHECKPOINT_NOTE_KEY_ID_BYTES = 4;
/** The longest base64 of key ID ‖ signature read on one line (Ed25519 needs 92 characters). */
export const CHECKPOINT_NOTE_MAX_SIGNATURE_BASE64 = 128;
/**
 * The longest signature line, LF excluded: the prefix (U+2014 is 3 bytes,
 * then a space), a name no longer than the longest text (the name is the
 * origin, a line of the text), a space and the base64.
 */
export const CHECKPOINT_NOTE_MAX_SIGNATURE_LINE_BYTES =
  4 + CHECKPOINT_NOTE_MAX_TEXT_BYTES + 1 + CHECKPOINT_NOTE_MAX_SIGNATURE_BASE64;
/**
 * The longest signed note that is read, asked before it is decoded: the
 * longest text, the empty line and the most signature lines of the longest
 * length, each with its LF. A note the builder gives for any text it accepts
 * is within it.
 */
export const CHECKPOINT_NOTE_MAX_BYTES =
  CHECKPOINT_NOTE_MAX_TEXT_BYTES +
  1 +
  CHECKPOINT_NOTE_MAX_SIGNATURES * (CHECKPOINT_NOTE_MAX_SIGNATURE_LINE_BYTES + 1);

// The signature type of a C2SP Ed25519 key (signed-note, "Signature types").
const ED25519_TYPE = 0x01;
const SIGNATURE_PREFIX = "— ";
const ED25519_SPKI_PREFIX = Uint8Array.from([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
]);
const TREE_SIZE = /^(0|[1-9][0-9]*)$/;
// A signed-note key name: no Unicode space, no plus sign (signed-note), and
// here also no control or format character, so one name has one spelling.
const NAME_FORBIDDEN = /[\s+\p{Cc}\p{Cf}\p{Cs}]/u;
// Under the u flag a surrogate matches only when it is lone: text that is not well formed.
const LONE_SURROGATE = /\p{Cs}/u;
const STANDARD_BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** What the text of a checkpoint says. `rootHash` is the 32-byte Merkle root. */
export type CheckpointNoteBody = {
  origin: string;
  treeSize: number;
  rootHash: Uint8Array;
};

/** One signature line, read but not yet checked. */
export type CheckpointNoteSignature = {
  name: string;
  keyId: Uint8Array;
  signature: Uint8Array;
};

export type ParsedCheckpointNote = CheckpointNoteBody & {
  /** The signed text, final LF included. */
  text: string;
  signatures: CheckpointNoteSignature[];
};

/** What `verifyCheckpointNote` can say. Never carries an input value. */
export type CheckpointNoteProblem =
  "note_malformed" | "key_invalid" | "origin_mismatch" | "signature_missing" | "signature_invalid";

export type CheckpointNoteVerification =
  | { ok: true; treeSize: number; rootHash: Uint8Array }
  | { ok: false; problem: CheckpointNoteProblem };

const encoder = new TextEncoder();

/** Whether `value` can be an origin and so a key name: non-empty, no space, plus or control character. */
export function isCheckpointOrigin(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !NAME_FORBIDDEN.test(value);
}

/** Standard base64 with padding of exactly `length` bytes in its one spelling, or null. */
function decodeStandardBase64(text: string, length?: number): Uint8Array | null {
  if (!STANDARD_BASE64.test(text) || text.length % 4 !== 0) return null;
  const bytes = Buffer.from(text, "base64");
  if (length !== undefined && bytes.byteLength !== length) return null;
  if (bytes.toString("base64") !== text) return null;
  return new Uint8Array(bytes);
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

/**
 * The note text of a checkpoint, or null for an origin that cannot be a key
 * name, a tree size that is not a safe non-negative integer, a root that is
 * not 32 bytes or a text longer than CHECKPOINT_NOTE_MAX_TEXT_BYTES.
 */
export function checkpointNoteText(body: CheckpointNoteBody): string | null {
  if (
    !isCheckpointOrigin(body.origin) ||
    !Number.isSafeInteger(body.treeSize) ||
    body.treeSize < 0 ||
    !(body.rootHash instanceof Uint8Array) ||
    body.rootHash.byteLength !== 32
  ) {
    return null;
  }
  const text = `${body.origin}\n${body.treeSize}\n${toBase64(body.rootHash)}\n`;
  return encoder.encode(text).byteLength <= CHECKPOINT_NOTE_MAX_TEXT_BYTES ? text : null;
}

/** The C2SP key ID of an Ed25519 key: SHA-256(UTF-8(name) ‖ LF ‖ 0x01 ‖ key32)[:4]. */
export function checkpointNoteKeyId(name: string, publicKey: Uint8Array): Uint8Array {
  if (!isCheckpointOrigin(name)) throw new TypeError("checkpoint note: key name is not valid");
  if (publicKey.byteLength !== 32) throw new TypeError("checkpoint note: key is not 32 bytes");
  const digest = createHash("sha256")
    .update(encoder.encode(`${name}\n`))
    .update(Uint8Array.of(ED25519_TYPE))
    .update(publicKey)
    .digest();
  return new Uint8Array(digest.subarray(0, CHECKPOINT_NOTE_KEY_ID_BYTES));
}

/** One signature line, final LF included: `— <name> base64(keyID ‖ signature)`. */
export function checkpointNoteSignatureLine(
  name: string,
  keyId: Uint8Array,
  signature: Uint8Array,
): string {
  if (!isCheckpointOrigin(name)) throw new TypeError("checkpoint note: key name is not valid");
  if (keyId.byteLength !== CHECKPOINT_NOTE_KEY_ID_BYTES || signature.byteLength !== 64) {
    throw new TypeError("checkpoint note: key ID or signature has the wrong length");
  }
  const joined = new Uint8Array(CHECKPOINT_NOTE_KEY_ID_BYTES + 64);
  joined.set(keyId, 0);
  joined.set(signature, CHECKPOINT_NOTE_KEY_ID_BYTES);
  return `${SIGNATURE_PREFIX}${name} ${toBase64(joined)}\n`;
}

/** The signed note: the text, one empty line, then the signature line of `name`. */
export function signedCheckpointNote(
  text: string,
  name: string,
  keyId: Uint8Array,
  signature: Uint8Array,
): string {
  return `${text}\n${checkpointNoteSignatureLine(name, keyId, signature)}`;
}

function decodeNote(note: Uint8Array | string): string | null {
  if (typeof note === "string") {
    return !LONE_SURROGATE.test(note) &&
      encoder.encode(note).byteLength <= CHECKPOINT_NOTE_MAX_BYTES
      ? note
      : null;
  }
  if (!(note instanceof Uint8Array) || note.byteLength > CHECKPOINT_NOTE_MAX_BYTES) return null;
  // Strict UTF-8; a kept byte order mark stays a character and fails the origin.
  return decodeStrictUtf8(note);
}

function parseSignatureLine(line: string): CheckpointNoteSignature | null {
  if (!line.startsWith(SIGNATURE_PREFIX)) return null;
  if (encoder.encode(line).byteLength > CHECKPOINT_NOTE_MAX_SIGNATURE_LINE_BYTES) return null;
  const rest = line.slice(SIGNATURE_PREFIX.length);
  const space = rest.indexOf(" ");
  if (space <= 0) return null;
  const name = rest.slice(0, space);
  const encoded = rest.slice(space + 1);
  if (
    !isCheckpointOrigin(name) ||
    encoder.encode(name).byteLength > CHECKPOINT_NOTE_MAX_TEXT_BYTES ||
    encoded.length === 0 ||
    encoded.length > CHECKPOINT_NOTE_MAX_SIGNATURE_BASE64
  ) {
    return null;
  }
  const bytes = decodeStandardBase64(encoded);
  if (bytes === null || bytes.byteLength <= CHECKPOINT_NOTE_KEY_ID_BYTES) return null;
  return {
    name,
    keyId: bytes.slice(0, CHECKPOINT_NOTE_KEY_ID_BYTES),
    signature: bytes.slice(CHECKPOINT_NOTE_KEY_ID_BYTES),
  };
}

/**
 * A signed checkpoint note read in its one spelling, or null: strict UTF-8,
 * a text of exactly three LF-ended lines (origin, tree size, root) of at most
 * CHECKPOINT_NOTE_MAX_TEXT_BYTES, one empty line, then one to
 * CHECKPOINT_NOTE_MAX_SIGNATURES well-formed signature lines, each ending in
 * LF. Signature lines of other keys are kept; only the caller's key is checked.
 */
export function parseSignedCheckpointNote(note: Uint8Array | string): ParsedCheckpointNote | null {
  const whole = decodeNote(note);
  if (whole === null) return null;
  const split = whole.indexOf("\n\n");
  if (split < 0) return null;
  const text = whole.slice(0, split + 1);
  const block = whole.slice(split + 2);
  if (encoder.encode(text).byteLength > CHECKPOINT_NOTE_MAX_TEXT_BYTES) return null;

  const lines = text.split("\n");
  // Three lines and the empty string after the final LF.
  if (lines.length !== 4 || lines[3] !== "") return null;
  const [origin, size, root] = lines as [string, string, string];
  if (!isCheckpointOrigin(origin) || !TREE_SIZE.test(size)) return null;
  const treeSize = Number(size);
  if (!Number.isSafeInteger(treeSize)) return null;
  const rootHash = decodeStandardBase64(root, 32);
  if (rootHash === null) return null;

  if (!block.endsWith("\n")) return null;
  const signatureLines = block.slice(0, -1).split("\n");
  if (signatureLines.length > CHECKPOINT_NOTE_MAX_SIGNATURES) return null;
  const signatures: CheckpointNoteSignature[] = [];
  for (const line of signatureLines) {
    const signature = parseSignatureLine(line);
    if (signature === null) return null;
    signatures.push(signature);
  }
  return { text, origin, treeSize, rootHash, signatures };
}

/**
 * Whether `note` is a checkpoint of `trusted.origin` signed by
 * `trusted.publicKey` (raw 32-byte Ed25519). The key is the verifier's, given
 * apart from the note; its signature line is found by the origin as name and
 * the key ID derived from the key, and nothing else in the note is trusted
 * before that signature verifies over the exact text bytes.
 */
export function verifyCheckpointNote(
  note: Uint8Array | string,
  trusted: { origin: string; publicKey: Uint8Array },
): CheckpointNoteVerification {
  const refuse = (problem: CheckpointNoteProblem): CheckpointNoteVerification => ({
    ok: false,
    problem,
  });
  if (
    !isCheckpointOrigin(trusted.origin) ||
    !(trusted.publicKey instanceof Uint8Array) ||
    trusted.publicKey.byteLength !== 32 ||
    !isSoundEd25519Point(trusted.publicKey)
  ) {
    return refuse("key_invalid");
  }
  const parsed = parseSignedCheckpointNote(note);
  if (parsed === null) return refuse("note_malformed");
  if (parsed.origin !== trusted.origin) return refuse("origin_mismatch");

  const keyId = checkpointNoteKeyId(trusted.origin, trusted.publicKey);
  const line = parsed.signatures.find(
    (signature) => signature.name === trusted.origin && sameBytes(signature.keyId, keyId),
  );
  if (line === undefined) return refuse("signature_missing");
  if (line.signature.byteLength !== 64 || !isCanonicalEd25519Signature(line.signature)) {
    return refuse("signature_invalid");
  }
  let valid: boolean;
  try {
    const spki = new Uint8Array(ED25519_SPKI_PREFIX.length + 32);
    spki.set(ED25519_SPKI_PREFIX, 0);
    spki.set(trusted.publicKey, ED25519_SPKI_PREFIX.length);
    const key = createPublicKey({ key: Buffer.from(spki), format: "der", type: "spki" });
    valid = verify(null, encoder.encode(parsed.text), key, line.signature);
  } catch {
    return refuse("signature_invalid");
  }
  return valid
    ? { ok: true, treeSize: parsed.treeSize, rootHash: parsed.rootHash }
    : refuse("signature_invalid");
}
