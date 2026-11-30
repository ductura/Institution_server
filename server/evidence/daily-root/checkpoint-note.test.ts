// M3.9-P05: the signed checkpoint note against the known-answer vector of
// docs/backend/evidencija.md §4.1 (Ductus, line 40 in server/domain/forensics/golden-vectors/ductus-docs.txt)
// and the refusals the ADR §12 asks for. The key is the public RFC 8032 test
// key; its private seed is used here only to show the bytes are reproduced.
import { createHash, createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  CHECKPOINT_NOTE_MAX_BYTES,
  CHECKPOINT_NOTE_MAX_SIGNATURE_LINE_BYTES,
  CHECKPOINT_NOTE_MAX_SIGNATURES,
  CHECKPOINT_NOTE_MAX_TEXT_BYTES,
  checkpointNoteKeyId,
  checkpointNoteSignatureLine,
  checkpointNoteText,
  isCheckpointOrigin,
  parseSignedCheckpointNote,
  signedCheckpointNote,
  verifyCheckpointNote,
} from "./checkpoint-note.ts";

const RFC8032_SEED = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
const PUBLIC_KEY = Buffer.from(
  "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
  "hex",
);
const ORIGIN = "ductus.example/log";
const EMPTY_ROOT = createHash("sha256").digest();
const TEXT = "ductus.example/log\n0\n47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=\n";
const SIGNATURE_HEX =
  "7496eaafeb57fa3fd1c902c726cc3ad6bc37a41fa959f484639dc33e5c25f355876412d6938b76a86141f1ed3e6d7c73826c974d27b660546d55c0fa6c752a06";
const KEY_ID = "eec718bd";
const VKEY = "ductus.example/log+eec718bd+AddamAGCsQq31Uv+08lkBzoO4XLz2qYjJa8CGmj3B1Ea";
const SIGNATURE_LINE =
  "— ductus.example/log 7scYvXSW6q/rV/o/0ckCxybMOta8N6QfqVn0hGOdwz5cJfNVh2QS1pOLdqhhQfHtPm18c4Jsl00ntmBUbVXA+mx1KgY=";
const NOTE = `${TEXT}\n${SIGNATURE_LINE}\n`;

const privateKey = createPrivateKey({
  key: Buffer.concat([
    Buffer.from("302e020100300506032b657004220420", "hex"),
    Buffer.from(RFC8032_SEED, "hex"),
  ]),
  format: "der",
  type: "pkcs8",
});
const trusted = { origin: ORIGIN, publicKey: new Uint8Array(PUBLIC_KEY) };

describe("checkpoint note: known answer (docs/backend/evidencija.md §4.1)", () => {
  it("is the vector written in the Ductus document, line for line", () => {
    const doc = readFileSync(
      new URL("../../domain/forensics/golden-vectors/ductus-docs.txt", import.meta.url),
      "utf8",
    );
    expect(doc).toContain(
      "UTF-8 `ductus.example/log\\n0\\n47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=\\n`",
    );
    expect(doc).toContain(`RAW Ed25519 potpis (64B) nad tim bajtovima: \`${SIGNATURE_HEX}\``);
    expect(doc).toContain(`daje \`${KEY_ID}\``);
    expect(doc).toContain(`Kanonski verifier key \`${VKEY}\``);
    expect(doc).toContain(`signature line je točno \`${SIGNATURE_LINE}\``);
  });

  it("builds the exact text, key ID, signature line and note from the RFC 8032 test key", () => {
    const text = checkpointNoteText({ origin: ORIGIN, treeSize: 0, rootHash: EMPTY_ROOT });
    expect(text).toBe(TEXT);
    const signature = sign(null, Buffer.from(text!, "utf8"), privateKey);
    expect(signature.toString("hex")).toBe(SIGNATURE_HEX);
    const keyId = checkpointNoteKeyId(ORIGIN, PUBLIC_KEY);
    expect(Buffer.from(keyId).toString("hex")).toBe(KEY_ID);
    // The verifier key of the document: name, key ID, then 0x01 ‖ key in base64.
    expect(
      `${ORIGIN}+${KEY_ID}+${Buffer.concat([Buffer.of(1), PUBLIC_KEY]).toString("base64")}`,
    ).toBe(VKEY);
    expect(checkpointNoteSignatureLine(ORIGIN, keyId, signature)).toBe(`${SIGNATURE_LINE}\n`);
    expect(signedCheckpointNote(text!, ORIGIN, keyId, signature)).toBe(NOTE);
  });

  it("verifies the vector and reads its size and root", () => {
    const answer = verifyCheckpointNote(Buffer.from(NOTE, "utf8"), trusted);
    expect(answer).toEqual({ ok: true, treeSize: 0, rootHash: new Uint8Array(EMPTY_ROOT) });
    expect(parseSignedCheckpointNote(NOTE)?.signatures).toHaveLength(1);
  });
});

describe("checkpoint note: refusals (ADR §12)", () => {
  const refused = (note: string | Uint8Array, given = trusted) =>
    verifyCheckpointNote(note, given) as { ok: false; problem: string };

  it("refuses a note without the final LF, with extra or missing lines, or CRLF", () => {
    for (const note of [
      NOTE.slice(0, -1),
      `${TEXT.slice(0, -1)}\n${SIGNATURE_LINE}\n`,
      `${TEXT}extension\n\n${SIGNATURE_LINE}\n`,
      `${ORIGIN}\n0\n\n${SIGNATURE_LINE}\n`,
      NOTE.replaceAll("\n", "\r\n"),
      `${TEXT}\n${SIGNATURE_LINE}\n\n`,
      `${TEXT}\n`,
      TEXT,
    ]) {
      expect(refused(note).problem).toBe("note_malformed");
    }
  });

  it("refuses a size with a leading zero or sign and a root in another spelling", () => {
    for (const text of [
      `${ORIGIN}\n00\n47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=\n`,
      `${ORIGIN}\n+0\n47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=\n`,
      `${ORIGIN}\n0\n47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU=\n`,
      `${ORIGIN}\n0\n47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU\n`,
      `${ORIGIN}\n0\n${EMPTY_ROOT.subarray(1).toString("base64")}\n`,
    ]) {
      expect(refused(`${text}\n${SIGNATURE_LINE}\n`).problem).toBe("note_malformed");
    }
  });

  it("refuses another prefix of the signature line and a signature without its key ID", () => {
    const bare = Buffer.from(SIGNATURE_HEX, "hex").toString("base64");
    for (const line of [
      SIGNATURE_LINE.replace("—", "-"),
      SIGNATURE_LINE.replace("— ", "—"),
      SIGNATURE_LINE.replace(`${ORIGIN} `, `${ORIGIN}  `),
    ]) {
      expect(refused(`${TEXT}\n${line}\n`).problem).toBe("note_malformed");
    }
    expect(refused(`${TEXT}\n— ${ORIGIN} ${bare}\n`).problem).toBe("signature_missing");
  });

  it("refuses a wrong key ID, a key ID from another name and another signer name", () => {
    const signature = Buffer.from(SIGNATURE_HEX, "hex");
    const kmsLike = createHash("sha256")
      .update("arn:aws:kms:eu-central-1:000000000000:key/x")
      .digest()
      .subarray(0, 4);
    const otherName = checkpointNoteKeyId("other.example/log", PUBLIC_KEY);
    for (const keyId of [kmsLike, otherName]) {
      const line = checkpointNoteSignatureLine(ORIGIN, keyId, signature);
      expect(refused(`${TEXT}\n${line}`).problem).toBe("signature_missing");
    }
    const renamed = checkpointNoteSignatureLine(
      "other.example/log",
      checkpointNoteKeyId(ORIGIN, PUBLIC_KEY),
      signature,
    );
    expect(refused(`${TEXT}\n${renamed}`).problem).toBe("signature_missing");
  });

  it("refuses a note of another origin, a changed text and a signature over SHA-256 of the text", () => {
    expect(refused(NOTE, { ...trusted, origin: "other.example/log" }).problem).toBe(
      "origin_mismatch",
    );
    const changed = NOTE.replace(`${ORIGIN}\n0\n`, `${ORIGIN}\n1\n`);
    expect(refused(changed).problem).toBe("signature_invalid");
    const prehashed = sign(null, createHash("sha256").update(TEXT).digest(), privateKey);
    const line = checkpointNoteSignatureLine(
      ORIGIN,
      checkpointNoteKeyId(ORIGIN, PUBLIC_KEY),
      prehashed,
    );
    expect(refused(`${TEXT}\n${line}`).problem).toBe("signature_invalid");
  });

  it("keeps other keys' lines and checks only the trusted one", () => {
    const other = `— witness.example/w ${Buffer.alloc(68, 7).toString("base64")}`;
    expect(verifyCheckpointNote(`${TEXT}\n${other}\n${SIGNATURE_LINE}\n`, trusted).ok).toBe(true);
    expect(refused(`${TEXT}\n${other}\n`).problem).toBe("signature_missing");
  });

  it("refuses a bad trusted key, a byte order mark and bytes that are not UTF-8", () => {
    expect(refused(NOTE, { origin: ORIGIN, publicKey: new Uint8Array(31) }).problem).toBe(
      "key_invalid",
    );
    // The identity point has small order: anyone could sign under it.
    const identity = new Uint8Array(32);
    identity[0] = 1;
    expect(refused(NOTE, { origin: ORIGIN, publicKey: identity }).problem).toBe("key_invalid");
    expect(
      refused(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(NOTE)])).problem,
    ).toBe("note_malformed");
    expect(refused(Buffer.from([0xff, 0xfe, 0x0a])).problem).toBe("note_malformed");
  });

  it("bounds each signature line and the whole note, and keeps a note at the bounds", () => {
    const fits = `— ${"w".repeat(CHECKPOINT_NOTE_MAX_TEXT_BYTES)} ${Buffer.alloc(96, 7).toString("base64")}`;
    expect(Buffer.byteLength(fits)).toBe(CHECKPOINT_NOTE_MAX_SIGNATURE_LINE_BYTES);
    const many = Array.from({ length: CHECKPOINT_NOTE_MAX_SIGNATURES - 1 }, () => fits);
    const longest = `${TEXT}\n${[...many, SIGNATURE_LINE].join("\n")}\n`;
    expect(Buffer.byteLength(longest)).toBeLessThanOrEqual(CHECKPOINT_NOTE_MAX_BYTES);
    expect(verifyCheckpointNote(longest, trusted).ok).toBe(true);
    const longName = `— ${"w".repeat(CHECKPOINT_NOTE_MAX_TEXT_BYTES + 1)} ${Buffer.alloc(68, 7).toString("base64")}`;
    const longBase64 = `— w ${Buffer.alloc(97, 7).toString("base64")}`;
    for (const line of [longName, longBase64]) {
      expect(refused(`${TEXT}\n${line}\n${SIGNATURE_LINE}\n`).problem).toBe("note_malformed");
    }
    const tooMany = `${TEXT}\n${[...many, fits, SIGNATURE_LINE].join("\n")}\n`;
    expect(refused(tooMany).problem).toBe("note_malformed");
  });

  it("refuses a text longer than 4096 bytes before it is built, and origins that cannot be key names", () => {
    const long = "a".repeat(CHECKPOINT_NOTE_MAX_TEXT_BYTES);
    expect(checkpointNoteText({ origin: long, treeSize: 0, rootHash: EMPTY_ROOT })).toBeNull();
    const fits = "a".repeat(CHECKPOINT_NOTE_MAX_TEXT_BYTES - 48);
    expect(checkpointNoteText({ origin: fits, treeSize: 0, rootHash: EMPTY_ROOT })).not.toBeNull();
    for (const origin of ["", "a b", "a+b", "a\nb", "a b", "﻿a", "a​b"]) {
      expect(isCheckpointOrigin(origin)).toBe(false);
      expect(checkpointNoteText({ origin, treeSize: 0, rootHash: EMPTY_ROOT })).toBeNull();
    }
    for (const treeSize of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(checkpointNoteText({ origin: ORIGIN, treeSize, rootHash: EMPTY_ROOT })).toBeNull();
    }
  });
});
