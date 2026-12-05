import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { parseSignedCheckpointNote } from "./checkpoint-note.ts";
import {
  COSIGNATURE_V1_TYPE,
  cosignatureKeyId,
  cosignatureMessage,
  isCosignatureOf,
  parseWitnessVerifierKey,
  verifyCosignature,
  witnessVerifierKey,
} from "./cosignature.ts";
import { cosignLine, testWitness } from "./witness.fixture.ts";

// EVID-JAVNO-SIDRO: C2SP tlog-cosignature (cosignature/v1). Invented witness
// names (`witness.invalid/...`) and fresh keys only.

const TEXT = "ductus.example/log\n3\nRmFrZVJvb3RGYWtlUm9vdEZha2VSb290RmFrZVJvb3Q=\n";

function lineOf(text: string, line: string) {
  const parsed = parseSignedCheckpointNote(`${text}\n${line}`);
  if (parsed === null) throw new Error("line does not parse");
  return parsed.signatures[0]!;
}

describe("cosignature/v1 (C2SP tlog-cosignature)", () => {
  it("derives the key ID with the type byte 0x04, not the checkpoint's 0x01", () => {
    const witness = testWitness();
    const expected = createHash("sha256")
      .update(`${witness.name}\n`)
      .update(Uint8Array.of(0x04))
      .update(witness.publicKey)
      .digest()
      .subarray(0, 4);
    expect(COSIGNATURE_V1_TYPE).toBe(0x04);
    expect(Buffer.from(cosignatureKeyId(witness.name, witness.publicKey))).toEqual(expected);
  });

  it("signs the fixed header, the time and the note text", () => {
    expect(new TextDecoder().decode(cosignatureMessage(TEXT, 1_700_000_000))).toBe(
      `cosignature/v1\ntime 1700000000\n${TEXT}`,
    );
    expect(() => cosignatureMessage(TEXT, -1)).toThrow();
    expect(() => cosignatureMessage(TEXT, 1.5)).toThrow();
  });

  it("verifies a witness's line and returns its time", () => {
    const witness = testWitness();
    const line = lineOf(TEXT, cosignLine(witness, TEXT, 1_700_000_123));
    expect(isCosignatureOf(line, witness)).toBe(true);
    expect(verifyCosignature(TEXT, line, witness)).toEqual({ ok: true, time: 1_700_000_123 });
  });

  it("refuses another text, another key, another name and a changed time", () => {
    const witness = testWitness();
    const other = testWitness();
    const line = lineOf(TEXT, cosignLine(witness, TEXT, 1_700_000_000));
    const otherText = TEXT.replace("\n3\n", "\n4\n");
    expect(verifyCosignature(otherText, line, witness)).toEqual({
      ok: false,
      problem: "signature_invalid",
    });
    expect(verifyCosignature(TEXT, line, { ...other, name: witness.name })).toEqual({
      ok: false,
      problem: "key_id_mismatch",
    });
    expect(verifyCosignature(TEXT, line, testWitness("witness.invalid/w2"))).toEqual({
      ok: false,
      problem: "name_mismatch",
    });
    const changed = { ...line, signature: new Uint8Array(line.signature) };
    changed.signature[7] = changed.signature[7]! ^ 1;
    expect(verifyCosignature(TEXT, changed, witness)).toEqual({
      ok: false,
      problem: "signature_invalid",
    });
  });

  it("refuses a checkpoint signature (64 bytes) in place of a cosignature (72 bytes)", () => {
    const witness = testWitness();
    const line = lineOf(TEXT, cosignLine(witness, TEXT, 1));
    expect(
      verifyCosignature(TEXT, { ...line, signature: line.signature.slice(8) }, witness),
    ).toEqual({ ok: false, problem: "cosignature_malformed" });
  });

  it("reads a verifier key and writes it back the same", () => {
    const witness = testWitness();
    const vkey = witnessVerifierKey(witness);
    expect(vkey.startsWith(`${witness.name}+`)).toBe(true);
    const read = parseWitnessVerifierKey(vkey);
    expect(read?.name).toBe(witness.name);
    expect(Buffer.from(read!.publicKey)).toEqual(Buffer.from(witness.publicKey));
  });

  it("refuses a verifier key of another shape, type or key ID", () => {
    // A key ID of digits only reads the same in upper case: draw until it has a
    // letter, so the upper-case case below is always a different string.
    let vkey = witnessVerifierKey(testWitness());
    while (!/[a-f]/.test(vkey.split("+")[1]!)) vkey = witnessVerifierKey(testWitness());
    const [name, keyId, key] = vkey.split("+") as [string, string, string];
    expect(keyId.toUpperCase()).not.toBe(keyId);
    const typed = Buffer.from(key, "base64");
    typed[0] = 0x01;
    const flipped = (Number.parseInt(keyId.slice(0, 2), 16) ^ 1).toString(16).padStart(2, "0");
    for (const bad of [
      42,
      "",
      `${name}+${keyId}`,
      `${name}+${keyId}+${key}+x`,
      `${name}+${keyId.toUpperCase()}+${key}`,
      `${name}+${flipped}${keyId.slice(2)}+${key}`,
      `${name}+${keyId}+${typed.toString("base64")}`,
      `${name}+${keyId}+${key.slice(0, -4)}`,
      `bad name+${keyId}+${key}`,
      `${name}+${keyId}+${Buffer.alloc(33, 0).fill(4, 0, 1).toString("base64")}`,
    ])
      expect(parseWitnessVerifierKey(bad)).toBeNull();
  });
});
