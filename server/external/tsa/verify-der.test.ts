import { createFakeClock } from "@ductura/test-fakes/clock";
import { createFakeTsa, createTestPki } from "@ductura/test-fakes/tsa";
import { beforeAll, describe, expect, it } from "vitest";

import {
  buildTimeStampRequest,
  newNonce,
  parseCertificates,
  type TimeStampExpectation,
  type TrustMaterial,
  verifyTimeStampResponse,
} from "./index.ts";

// SRV-TSA-PROVJERA: the response is read in DER only. Each case below keeps
// the content of a valid response and changes only its encoding, outside every
// signature: BER reads it the same way, DER has one encoding per content.
const START = "2026-11-27T03:00:00.000Z";
const DIGEST = new Uint8Array(32).map((_, i) => (i * 37 + 11) & 0xff);

let der: Uint8Array;
let expectation: TimeStampExpectation;
let trust: TrustMaterial;

beforeAll(async () => {
  const clock = createFakeClock(START);
  const pki = await createTestPki(new Date(START));
  const tsa = await createFakeTsa({ mode: "valid", pki, clock });
  const nonce = newNonce();
  const request = buildTimeStampRequest(DIGEST, nonce);
  if (!request.ok) throw new Error(request.error.code);
  const response = await tsa.fetch("https://tsa.ductura.invalid/", {
    method: "POST",
    body: request.value,
  });
  der = new Uint8Array(await response.arrayBuffer());
  expectation = {
    digest: DIGEST,
    nonce,
    notBefore: new Date(Date.parse(START) - 60_000),
    notAfter: new Date(Date.parse(START) + 60_000),
  };
  trust = { anchors: parseCertificates([pki.root.der]) ?? [] };
});

const bytes = (...parts: (Uint8Array | readonly number[])[]): Uint8Array =>
  new Uint8Array(parts.flatMap((p) => [...p]));

/** A minimal DER length. */
const length = (n: number): number[] =>
  n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff];

const sequence = (content: Uint8Array): Uint8Array =>
  bytes([0x30], length(content.byteLength), content);

/**
 * TimeStampResp ::= SEQUENCE { status PKIStatusInfo, timeStampToken }, with the
 * status SEQUENCE { INTEGER granted } the fake TSA writes as 30 03 02 01 00.
 */
const parts = () => {
  expect([...der.subarray(0, 2)]).toEqual([0x30, 0x82]);
  const content = der.subarray(4);
  expect([...content.subarray(0, 5)]).toEqual([0x30, 0x03, 0x02, 0x01, 0x00]);
  return { content, token: content.subarray(5) };
};

describe("the response is read in DER only", () => {
  it("rebuilt in DER, the response is the same bytes and verifies", async () => {
    const rebuilt = sequence(parts().content);
    expect(rebuilt).toEqual(der);
    expect((await verifyTimeStampResponse(rebuilt, expectation, trust)).ok).toBe(true);
  });

  it("refuses a length in the long form where the short one fits", async () => {
    const changed = sequence(bytes([0x30, 0x81, 0x03, 0x02, 0x01, 0x00], parts().token));
    const result = await verifyTimeStampResponse(changed, expectation, trust);
    expect(!result.ok && result.error.code).toBe("TSA_MALFORMED");
  });

  it("refuses an INTEGER with a leading zero it does not need", async () => {
    const changed = sequence(bytes([0x30, 0x04, 0x02, 0x02, 0x00, 0x00], parts().token));
    const result = await verifyTimeStampResponse(changed, expectation, trust);
    expect(!result.ok && result.error.code).toBe("TSA_MALFORMED");
  });

  it("refuses the indefinite length of BER", async () => {
    const changed = bytes([0x30, 0x80], parts().content, [0x00, 0x00]);
    const result = await verifyTimeStampResponse(changed, expectation, trust);
    expect(!result.ok && result.error.code).toBe("TSA_MALFORMED");
  });
});
