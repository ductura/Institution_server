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
import { strictDer } from "./verify.ts";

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

const zeros = (n: number): number[] => new Array<number>(n).fill(0);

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

/** A value read as a tree: a constructed one keeps its children, a primitive one its content. */
type Node = { tag: number; children?: Node[]; content?: Uint8Array };

/** Reads definite lengths only (the fake TSA writes no other); no DER check of its own. */
function read(input: Uint8Array): Node {
  const one = (at: number): [Node, number] => {
    const tag = input[at]!;
    let length = input[at + 1]!;
    let next = at + 2;
    if (length >= 0x80) {
      const count = length & 0x7f;
      length = 0;
      for (let i = 0; i < count; i++) length = length * 256 + input[next + i]!;
      next += count;
    }
    const stop = next + length;
    if (!(tag & 0x20)) return [{ tag, content: input.subarray(next, stop) }, stop];
    const children: Node[] = [];
    for (let inner = next; inner < stop;) {
      const [child, after] = one(inner);
      children.push(child);
      inner = after;
    }
    return [{ tag, children }, stop];
  };
  return one(0)[0];
}

/** Writes the tree back with minimal lengths. */
function write(node: Node): Uint8Array {
  const content = node.children
    ? bytes(...node.children.map(write))
    : (node.content ?? new Uint8Array());
  return bytes([node.tag], length(content.byteLength), content);
}

/**
 * TimeStampResp > timeStampToken ContentInfo > [0] > SignedData >
 * encapContentInfo > [0] > eContent, the OCTET STRING that holds TSTInfo.
 */
const explicitEContent = (tree: Node): Node =>
  tree.children![1]!.children![1]!.children![0]!.children![2]!.children![1]!;

function withEContent(change: (eContent: Node) => Node): Uint8Array {
  const tree = read(der);
  const explicit = explicitEContent(tree);
  explicit.children![0] = change(explicit.children![0]!);
  return write(tree);
}

describe("the response is read in DER only", () => {
  it("rebuilt in DER, the response is the same bytes and verifies", async () => {
    const rebuilt = sequence(parts().content);
    expect(rebuilt).toEqual(der);
    expect((await verifyTimeStampResponse(rebuilt, expectation, trust)).ok).toBe(true);
  });

  it("the whole response of the fake TSA is DER at every level, eContent primitive", async () => {
    expect(strictDer(der)).toBe(true);
    expect(write(read(der))).toEqual(der);
    const eContent = explicitEContent(read(der)).children![0]!;
    expect(eContent.tag).toBe(0x04);
    expect(strictDer(eContent.content!)).toBe(true);
  });

  it("refuses eContent in the constructed form of BER, in two pieces", async () => {
    const changed = withEContent((node) => {
      const tstInfo = node.content!;
      return {
        tag: 0x24,
        children: [
          { tag: 0x04, content: tstInfo.subarray(0, 10) },
          { tag: 0x04, content: tstInfo.subarray(10) },
        ],
      };
    });
    expect(strictDer(changed)).toBe(false);
    const result = await verifyTimeStampResponse(changed, expectation, trust);
    expect(!result.ok && result.error.code).toBe("TSA_MALFORMED");
  });

  it("refuses a TSTInfo in BER inside a DER response", async () => {
    // TSTInfo ::= SEQUENCE { version INTEGER 1, ... }: version written as 02 02 00 01.
    const changed = withEContent((node) => {
      const tstInfo = read(node.content!);
      expect(tstInfo.children![0]).toEqual({ tag: 0x02, content: new Uint8Array([1]) });
      tstInfo.children![0] = { tag: 0x02, content: new Uint8Array([0, 1]) };
      return { tag: 0x04, content: write(tstInfo) };
    });
    // The response itself is DER; only the check of the TSTInfo bytes refuses it,
    // before the message digest that would also differ.
    expect(strictDer(changed)).toBe(true);
    const result = await verifyTimeStampResponse(changed, expectation, trust);
    expect(!result.ok && result.error.code).toBe("TSA_MALFORMED");
  });

  it.each([
    ["BOOLEAN other than 00 and FF", [0x30, 0x03, 0x01, 0x01, 0x01], false],
    ["BOOLEAN of two bytes", [0x30, 0x04, 0x01, 0x02, 0x00, 0x00], false],
    ["BOOLEAN FF", [0x30, 0x03, 0x01, 0x01, 0xff], true],
    ["BIT STRING without the unused-bits byte", [0x30, 0x02, 0x03, 0x00], false],
    ["BIT STRING with more than 7 unused bits", [0x30, 0x04, 0x03, 0x02, 0x08, 0x00], false],
    ["empty BIT STRING with unused bits", [0x30, 0x03, 0x03, 0x01, 0x01], false],
    ["BIT STRING whose unused bits are not zero", [0x30, 0x04, 0x03, 0x02, 0x01, 0x01], false],
    ["BIT STRING whose unused bits are zero", [0x30, 0x04, 0x03, 0x02, 0x01, 0x02], true],
    ["empty ENUMERATED", [0x30, 0x02, 0x0a, 0x00], false],
    ["ENUMERATED with a leading zero", [0x30, 0x04, 0x0a, 0x02, 0x00, 0x01], false],
    ["ENUMERATED with a leading FF", [0x30, 0x04, 0x0a, 0x02, 0xff, 0x80], false],
    ["ENUMERATED 0x0080", [0x30, 0x04, 0x0a, 0x02, 0x00, 0x80], true],
    ["tag number above 30", [0x30, 0x03, 0x1f, 0x1f, 0x00], false],
    ["constructed OCTET STRING", [0x30, 0x05, 0x24, 0x03, 0x04, 0x01, 0x00], false],
    ["constructed BIT STRING", [0x30, 0x06, 0x23, 0x04, 0x03, 0x02, 0x00, 0x00], false],
    ["constructed UTF8String", [0x30, 0x05, 0x2c, 0x03, 0x0c, 0x01, 0x41], false],
    ["SET and an explicit tag", [0x30, 0x04, 0x31, 0x00, 0xa0, 0x00], true],
    ["a byte after the value", [0x30, 0x00, 0x00], false],
    ["a length of more than 3 bytes", [0x04, 0x84, 0x00, 0x00, 0x00, 0x00], false],
    ["a long length with a leading zero byte", [0x04, 0x82, 0x00, 0x90, ...zeros(0x90)], false],
    ["a long length of one byte", [0x04, 0x81, 0x90, ...zeros(0x90)], true],
    ["NULL", [0x30, 0x02, 0x05, 0x00], true],
    ["NULL with content", [0x30, 0x03, 0x05, 0x01, 0x00], false],
    ["universal tag 0 inside a definite length", [0x30, 0x02, 0x00, 0x00], false],
    ["OBJECT IDENTIFIER 1.2.840", [0x06, 0x03, 0x2a, 0x86, 0x48], true],
    ["empty OBJECT IDENTIFIER", [0x30, 0x02, 0x06, 0x00], false],
    ["OBJECT IDENTIFIER with a leading 0x80", [0x06, 0x04, 0x2a, 0x80, 0x86, 0x48], false],
    ["OBJECT IDENTIFIER starting with 0x80", [0x06, 0x02, 0x80, 0x01], false],
    ["OBJECT IDENTIFIER ending inside a subidentifier", [0x06, 0x02, 0x2a, 0x86], false],
    ["RELATIVE-OID with a leading 0x80", [0x0d, 0x02, 0x80, 0x01], false],
  ])("%s: bytes %j", (_name, value, ok) => {
    expect(strictDer(new Uint8Array(value))).toBe(ok);
  });

  it("refuses a digest algorithm OID with a subidentifier in more bytes than it needs", async () => {
    // SHA-256 2.16.840.1.101.3.4.2.1; the last subidentifier 1 written as 80 01.
    const sha256 = [0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01];
    const tree = read(der);
    const first = (node: Node): Node | undefined =>
      node.tag === 0x06 && [...(node.content ?? [])].join() === sha256.join()
        ? node
        : node.children?.map(first).find(Boolean);
    const oid = first(tree);
    expect(oid).toBeDefined();
    oid!.content = new Uint8Array([...sha256.slice(0, -1), 0x80, 0x01]);
    const changed = write(tree);
    expect(strictDer(changed)).toBe(false);
    const result = await verifyTimeStampResponse(changed, expectation, trust);
    expect(!result.ok && result.error.code).toBe("TSA_MALFORMED");
  });

  it("stops the walk past MAX_DER_DEPTH (32) nested values", () => {
    const nested = (levels: number): Uint8Array => {
      let value: Uint8Array = new Uint8Array([0x30, 0x00]);
      for (let i = 1; i < levels; i++) value = sequence(value);
      return value;
    };
    expect(strictDer(nested(33))).toBe(true);
    expect(strictDer(nested(34))).toBe(false);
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
