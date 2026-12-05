// EVID-JAVNO-SIDRO: an invented witness for tests (C2SP cosignature/v1): a
// fresh Ed25519 key and the line it would sign. Never a real witness.
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";

import { cosignatureLine, cosignatureMessage, type WitnessKey } from "./cosignature.ts";

export type TestWitness = WitnessKey & { privateKey: KeyObject };

export function testWitness(name = "witness.invalid/w1"): TestWitness {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = new Uint8Array(publicKey.export({ format: "der", type: "spki" }).subarray(12));
  return { name, publicKey: raw, privateKey };
}

/** A cosignature line of `witness` over `text` at `time`, LF included. */
export function cosignLine(witness: TestWitness, text: string, time: number): string {
  return cosignatureLine(
    witness,
    time,
    sign(null, cosignatureMessage(text, time), witness.privateKey),
  );
}
