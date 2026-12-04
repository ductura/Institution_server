import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  addHashTreeRenewal,
  addTimeStampRenewal,
  archiveTimeStampHash,
  buildArchiveTimeStampTree,
  decodeArchiveTimeStampSequence,
  decodeEvidenceRecord,
  encodeArchiveTimeStampSequence,
  encodeEvidenceRecord,
  hashTreeRenewalInput,
  hashWith,
  rootOfReducedHashtree,
  startEvidenceRecord,
  timeStampRenewalInput,
  verifyEvidenceRecord,
  type ArchiveTimeStamp,
  type DataObjectHashes,
  type EvidenceRecord,
  type EvidenceRecordTimeStampVerifier,
  type HashAlgorithm,
  evidenceRecordInstantMs,
} from "./evidence-record-rfc4998.ts";

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");
const bytes = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "hex"));
const sha256 = (data: string | Uint8Array): Uint8Array =>
  new Uint8Array(createHash("sha256").update(data).digest());

// A stand-in for a TimeStampToken: SEQUENCE { OCTET STRING digest, UTF8String genTime }.
function fakeToken(digest: Uint8Array, genTime: string): Uint8Array {
  const time = new TextEncoder().encode(genTime);
  const body = [0x04, digest.length, ...digest, 0x0c, time.length, ...time];
  return Uint8Array.of(0x30, body.length, ...body);
}
/** The verification time of the tests: after every genTime used here. */
const NOW = "2030-01-01T00:00:00Z";

const fakeVerifier: EvidenceRecordTimeStampVerifier = (token, expected) => {
  const length = token[3]!;
  const digest = token.subarray(4, 4 + length);
  const genTime = new TextDecoder().decode(token.subarray(4 + length + 2));
  return Buffer.from(digest).equals(Buffer.from(expected))
    ? { ok: true, value: { genTime } }
    : { ok: false, error: { code: "DIGEST_MISMATCH", messageKey: "x" } };
};

const DATA = "invented daily checkpoint note\n";
const HASHES: DataObjectHashes = {
  "sha-256": hashWith("sha-256", new TextEncoder().encode(DATA)),
  "sha-384": hashWith("sha-384", new TextEncoder().encode(DATA)),
  "sha-512": hashWith("sha-512", new TextEncoder().encode(DATA)),
  "sha3-256": hashWith("sha3-256", new TextEncoder().encode(DATA)),
};

function stamp(
  alg: HashAlgorithm,
  digest: Uint8Array,
  genTime: string,
  tree: Uint8Array[][] = [],
): ArchiveTimeStamp {
  return { digestAlgorithm: alg, reducedHashtree: tree, timeStamp: fakeToken(digest, genTime) };
}

function must<T>(result: { ok: true; value: T } | { ok: false; error: { code: string } }): T {
  if (!result.ok) throw new Error(`unexpected ${result.error.code}`);
  return result.value;
}

function firstRecord(): EvidenceRecord {
  return must(startEvidenceRecord(stamp("sha-256", HASHES["sha-256"]!, "2026-01-01T00:00:00Z")));
}

function timestampRenewed(record: EvidenceRecord, genTime: string): EvidenceRecord {
  const input = must(timeStampRenewalInput(record));
  return must(addTimeStampRenewal(record, stamp(input.digestAlgorithm, input.digest, genTime)));
}

function hashtreeRenewed(
  record: EvidenceRecord,
  alg: HashAlgorithm,
  genTime: string,
): EvidenceRecord {
  const digest = must(hashTreeRenewalInput(HASHES[alg]!, record.archiveTimeStampSequence, alg));
  return must(addHashTreeRenewal(record, stamp(alg, digest, genTime)));
}

describe("hash tree (RFC 4998 section 4.2 and 4.3)", () => {
  it("matches a hand-computed two-leaf tree", () => {
    // sha256("abc") < sha256(""), so the node is H(abc-hash || empty-hash).
    const abc = bytes("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    const empty = bytes("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    const tree = must(buildArchiveTimeStampTree([empty, abc], "sha-256"));
    expect(hex(tree.root)).toBe("6f1290896ee81a0349174d19f4473d267a10289c40480861d5c42affffbd79f9");
    expect(tree.leaves.map((leaf) => hex(leaf.hash))).toEqual([hex(abc), hex(empty)]);
    expect(tree.leaves.map((leaf) => leaf.reducedHashtree.map((list) => list.map(hex)))).toEqual([
      [[hex(abc), hex(empty)]],
      [[hex(abc), hex(empty)]],
    ]);
    expect(
      hex(must(rootOfReducedHashtree(empty, tree.leaves[1]!.reducedHashtree, "sha-256"))),
    ).toBe(hex(tree.root));
  });

  it("has the single hash as root with no reduced tree", () => {
    const tree = must(buildArchiveTimeStampTree([sha256("only")], "sha-256"));
    expect(hex(tree.root)).toBe(hex(sha256("only")));
    expect(tree.leaves[0]!.reducedHashtree).toEqual([]);
    expect(hex(must(rootOfReducedHashtree(sha256("only"), [], "sha-256")))).toBe(
      hex(sha256("only")),
    );
  });

  it("carries an odd node up and every leaf of five reaches the root", () => {
    const leaves = ["a", "b", "c", "d", "e"].map((text) => sha256(text));
    const tree = must(buildArchiveTimeStampTree([...leaves, leaves[0]!], "sha-256")); // duplicate counts once
    expect(tree.leaves).toHaveLength(5);
    const sorted = tree.leaves.map((leaf) => leaf.hash);
    const node = (a: Uint8Array, b: Uint8Array) =>
      sha256(Buffer.concat([a, b].sort(Buffer.compare)));
    const expected = node(
      node(node(sorted[0]!, sorted[1]!), node(sorted[2]!, sorted[3]!)),
      sorted[4]!,
    );
    expect(hex(tree.root)).toBe(hex(expected));
    for (const leaf of tree.leaves)
      expect(hex(must(rootOfReducedHashtree(leaf.hash, leaf.reducedHashtree, "sha-256")))).toBe(
        hex(tree.root),
      );
    // The odd leaf has a one-hash first list and meets the four-leaf node at the top.
    expect(tree.leaves[4]!.reducedHashtree.map((list) => list.length)).toEqual([1, 1]);
  });

  it("builds and verifies trees under every algorithm", () => {
    for (const alg of ["sha-256", "sha-384", "sha-512", "sha3-256", "sha3-512"] as const) {
      const leaves = [1, 2, 3].map((n) => hashWith(alg, Uint8Array.of(n)));
      const tree = must(buildArchiveTimeStampTree(leaves, alg));
      for (const leaf of tree.leaves)
        expect(hex(must(rootOfReducedHashtree(leaf.hash, leaf.reducedHashtree, alg)))).toBe(
          hex(tree.root),
        );
    }
  });

  it("refuses a tampered leaf, a foreign leaf, wrong sizes and an empty set", () => {
    const tree = must(
      buildArchiveTimeStampTree(
        ["a", "b", "c"].map((t) => sha256(t)),
        "sha-256",
      ),
    );
    const first = tree.leaves[0]!;
    const flipped = new Uint8Array(first.hash);
    flipped[0] = flipped[0]! ^ 1;
    const tampered = rootOfReducedHashtree(flipped, first.reducedHashtree, "sha-256");
    expect(tampered).toMatchObject({ ok: false, error: { code: "LEAF_NOT_IN_FIRST_LIST" } });
    const altered = first.reducedHashtree.map((list) => list.map((hash) => new Uint8Array(hash)));
    altered[1]![0]![0] = altered[1]![0]![0]! ^ 1;
    const root = must(rootOfReducedHashtree(first.hash, altered, "sha-256"));
    expect(hex(root)).not.toBe(hex(tree.root));
    expect(buildArchiveTimeStampTree([], "sha-256")).toMatchObject({
      error: { code: "HASHES_EMPTY" },
    });
    expect(buildArchiveTimeStampTree([new Uint8Array(31)], "sha-256")).toMatchObject({
      error: { code: "HASH_INVALID" },
    });
    expect(rootOfReducedHashtree(first.hash, [[]], "sha-256")).toMatchObject({
      error: { code: "REDUCED_HASHTREE_INVALID" },
    });
  });
});

describe("renewal inputs (RFC 4998 section 5)", () => {
  it("hashes the DER timeStamp for timestamp renewal", () => {
    const record = firstRecord();
    const input = must(timeStampRenewalInput(record));
    expect(input.digestAlgorithm).toBe("sha-256");
    const token = record.archiveTimeStampSequence[0]![0]!.timeStamp;
    expect(hex(input.digest)).toBe(hex(sha256(token)));
    expect(hex(archiveTimeStampHash(token, "sha-256"))).toBe(hex(sha256(token)));
  });

  it("combines H(d) and H(ATSSeq) in binary order for hash-tree renewal", () => {
    const record = firstRecord();
    const sequence = must(encodeArchiveTimeStampSequence(record.archiveTimeStampSequence));
    const hd = hashWith("sha-512", new TextEncoder().encode(DATA));
    const ha = hashWith("sha-512", sequence);
    const expected = hashWith("sha-512", ...[hd, ha].sort(Buffer.compare));
    expect(hex(must(hashTreeRenewalInput(hd, record.archiveTimeStampSequence, "sha-512")))).toBe(
      hex(expected),
    );
  });
});

describe("evidence record verification (RFC 4998 section 5.3)", () => {
  it("verifies a one-stamp record built over a multi-leaf tree", () => {
    const tree = must(
      buildArchiveTimeStampTree(
        [HASHES["sha-256"]!, sha256("other-1"), sha256("other-2")],
        "sha-256",
      ),
    );
    const mine = tree.leaves.find((leaf) => hex(leaf.hash) === hex(HASHES["sha-256"]!))!;
    const record = must(
      startEvidenceRecord(
        stamp("sha-256", tree.root, "2026-01-01T00:00:00Z", mine.reducedHashtree),
      ),
    );
    expect(verifyEvidenceRecord(record, HASHES, fakeVerifier, NOW)).toEqual({
      ok: true,
      value: {
        chains: 1,
        timeStamps: 1,
        firstGenTime: "2026-01-01T00:00:00Z",
        lastGenTime: "2026-01-01T00:00:00Z",
      },
    });
  });

  it("verifies a single-leaf record and fails when the data object hash is wrong", () => {
    const record = firstRecord();
    expect(verifyEvidenceRecord(record, HASHES, fakeVerifier, NOW).ok).toBe(true);
    const wrong = { "sha-256": sha256("another document") };
    expect(verifyEvidenceRecord(record, wrong, fakeVerifier, NOW)).toMatchObject({
      error: { code: "TIME_STAMP_REJECTED" },
    });
    expect(verifyEvidenceRecord(record, {}, fakeVerifier, NOW)).toMatchObject({
      error: { code: "DATA_OBJECT_HASH_MISSING" },
    });
  });

  it("fails when a multi-leaf record's data hash is not in the first list", () => {
    const tree = must(buildArchiveTimeStampTree([HASHES["sha-256"]!, sha256("other")], "sha-256"));
    const record = must(
      startEvidenceRecord(
        stamp("sha-256", tree.root, "2026-01-01T00:00:00Z", tree.leaves[0]!.reducedHashtree),
      ),
    );
    const wrong = { "sha-256": sha256("tampered") };
    expect(verifyEvidenceRecord(record, wrong, fakeVerifier, NOW)).toMatchObject({
      error: { code: "LEAF_NOT_IN_FIRST_LIST" },
    });
  });

  it("verifies a chain of timestamp renewals and rejects a swapped link", () => {
    const record = timestampRenewed(
      timestampRenewed(firstRecord(), "2027-01-01T00:00:00Z"),
      "2028-01-01T00:00:00Z",
    );
    expect(record.archiveTimeStampSequence).toHaveLength(1);
    expect(record.archiveTimeStampSequence[0]).toHaveLength(3);
    expect(verifyEvidenceRecord(record, HASHES, fakeVerifier, NOW)).toMatchObject({
      ok: true,
      value: { chains: 1, timeStamps: 3, lastGenTime: "2028-01-01T00:00:00Z" },
    });
    const broken = structuredClone(record);
    broken.archiveTimeStampSequence[0]![1]!.timeStamp = fakeToken(
      sha256("not the previous stamp"),
      "2027-01-01T00:00:00Z",
    );
    expect(verifyEvidenceRecord(broken, HASHES, fakeVerifier, NOW)).toMatchObject({
      error: { code: "TIME_STAMP_REJECTED" },
    });
  });

  it("verifies hash-tree renewal across chains (sha-256 to sha-512 to sha3-256)", () => {
    let record = timestampRenewed(firstRecord(), "2027-01-01T00:00:00Z");
    record = hashtreeRenewed(record, "sha-512", "2028-01-01T00:00:00Z");
    record = timestampRenewed(record, "2029-01-01T00:00:00Z");
    record = hashtreeRenewed(record, "sha3-256", "2030-01-01T00:00:00Z");
    expect(record.digestAlgorithms).toEqual(["sha-256", "sha-512", "sha3-256"]);
    expect(record.archiveTimeStampSequence.map((chain) => chain.length)).toEqual([2, 2, 1]);
    expect(verifyEvidenceRecord(record, HASHES, fakeVerifier, NOW)).toMatchObject({
      ok: true,
      value: {
        chains: 3,
        timeStamps: 5,
        firstGenTime: "2026-01-01T00:00:00Z",
        lastGenTime: "2030-01-01T00:00:00Z",
      },
    });
    // Changing an old stamp changes H(ATSSeq): the later chain no longer verifies.
    const tampered = structuredClone(record);
    tampered.archiveTimeStampSequence[0]![1]!.timeStamp = fakeToken(
      sha256("x"),
      "2027-01-01T00:00:00Z",
    );
    expect(verifyEvidenceRecord(tampered, HASHES, fakeVerifier, NOW).ok).toBe(false);
    // A new chain that skipped H(ATSSeq) is refused.
    const skipped = structuredClone(firstRecord());
    skipped.archiveTimeStampSequence.push([
      stamp("sha-512", HASHES["sha-512"]!, "2028-01-01T00:00:00Z"),
    ]);
    skipped.digestAlgorithms = ["sha-256", "sha-512"];
    expect(verifyEvidenceRecord(skipped, HASHES, fakeVerifier, NOW)).toMatchObject({
      error: { code: "TIME_STAMP_REJECTED" },
    });
  });

  it("refuses times that go back, unreadable times and a rejecting port", () => {
    const back = timestampRenewed(firstRecord(), "2025-01-01T00:00:00Z");
    expect(verifyEvidenceRecord(back, HASHES, fakeVerifier, NOW)).toMatchObject({
      error: { code: "TIME_NOT_MONOTONIC" },
    });
    const odd = must(startEvidenceRecord(stamp("sha-256", HASHES["sha-256"]!, "yesterday")));
    expect(verifyEvidenceRecord(odd, HASHES, fakeVerifier, NOW)).toMatchObject({
      error: { code: "GEN_TIME_INVALID" },
    });
    const reject: EvidenceRecordTimeStampVerifier = () => ({
      ok: false,
      error: { code: "NO", messageKey: "no" },
    });
    expect(verifyEvidenceRecord(firstRecord(), HASHES, reject, NOW)).toMatchObject({
      error: { code: "TIME_STAMP_REJECTED" },
    });
    const throwing: EvidenceRecordTimeStampVerifier = () => {
      throw new Error("boom");
    };
    expect(verifyEvidenceRecord(firstRecord(), HASHES, throwing, NOW)).toMatchObject({ ok: false });
  });
});

describe("DER form", () => {
  // Hand-composed bytes of a record with one ATS: a two-leaf reduced tree and the time stamp 30 03 02 01 01.
  const ABC = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  const EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
  const SHA256_OID = "0609608648016503040201";
  const KNOWN_ANSWER = [
    "3072", // EvidenceRecord, 114 bytes
    "020101", // version v1
    `300d300b${SHA256_OID}`, // digestAlgorithms { sha-256 }
    "305e", // ArchiveTimeStampSequence
    "305c", // ArchiveTimeStampChain
    "305a", // ArchiveTimeStamp
    `a00b${SHA256_OID}`, // [0] digestAlgorithm
    "a246", // [2] reducedHashtree
    "3044", // PartialHashtree
    `0420${ABC}`,
    `0420${EMPTY}`,
    "3003020101", // timeStamp
  ].join("");

  const known: EvidenceRecord = {
    version: 1,
    digestAlgorithms: ["sha-256"],
    archiveTimeStampSequence: [
      [
        {
          digestAlgorithm: "sha-256",
          reducedHashtree: [[bytes(ABC), bytes(EMPTY)]],
          timeStamp: bytes("3003020101"),
        },
      ],
    ],
  };

  it("encodes the known-answer record to the hand-composed bytes and decodes them back", () => {
    expect(hex(must(encodeEvidenceRecord(known)))).toBe(KNOWN_ANSWER);
    const decoded = must(decodeEvidenceRecord(bytes(KNOWN_ANSWER)));
    expect(decoded).toEqual(known);
  });

  it("omits the reduced hash tree of a single leaf", () => {
    const single: EvidenceRecord = structuredClone(known);
    single.archiveTimeStampSequence[0]![0]!.reducedHashtree = [];
    const der = hex(must(encodeEvidenceRecord(single)));
    expect(der).toBe(`302a020101300d300b${SHA256_OID}301630143012a00b${SHA256_OID}3003020101`);
    expect(must(decodeEvidenceRecord(bytes(der)))).toEqual(single);
  });

  it("round-trips byte-exactly, also a record with renewals and the bare sequence", () => {
    let record = timestampRenewed(firstRecord(), "2027-01-01T00:00:00Z");
    record = hashtreeRenewed(record, "sha-512", "2028-01-01T00:00:00Z");
    const der = must(encodeEvidenceRecord(record));
    const decoded = must(decodeEvidenceRecord(der));
    expect(decoded).toEqual(record);
    expect(hex(must(encodeEvidenceRecord(decoded)))).toBe(hex(der));
    const sequence = must(encodeArchiveTimeStampSequence(record.archiveTimeStampSequence));
    expect(must(decodeArchiveTimeStampSequence(sequence))).toEqual(record.archiveTimeStampSequence);
    expect(verifyEvidenceRecord(decoded, HASHES, fakeVerifier, NOW).ok).toBe(true);
  });

  it("refuses indefinite length, trailing bytes, non-minimal length and a wrong tag", () => {
    const code = (der: string) => {
      const result = decodeEvidenceRecord(bytes(der));
      return result.ok ? "ok" : result.error.code;
    };
    expect(code(KNOWN_ANSWER)).toBe("ok");
    expect(code(KNOWN_ANSWER.replace(/^3072/, "3080") + "0000")).toBe("DER_LENGTH_NOT_MINIMAL");
    expect(code(KNOWN_ANSWER + "00")).toBe("DER_TRAILING_BYTES");
    expect(code(KNOWN_ANSWER.replace(/^3072/, "308172"))).toBe("DER_LENGTH_NOT_MINIMAL");
    expect(code(KNOWN_ANSWER.replace(/^3072/, "30820072"))).toBe("DER_LENGTH_NOT_MINIMAL");
    expect(code(KNOWN_ANSWER.replace(/^3072020101/, "3072030101"))).toBe("DER_TAG_UNEXPECTED");
    expect(code(`31${KNOWN_ANSWER.slice(2)}`)).toBe("DER_TAG_UNEXPECTED");
    expect(code(KNOWN_ANSWER.slice(0, -2))).toBe("DER_MALFORMED");
    expect(code("")).toBe("DER_MALFORMED");
    expect(code(KNOWN_ANSWER.replace("020101", "020102"))).toBe("RECORD_INVALID");
    expect(code(KNOWN_ANSWER.replace("3003020101", "3103020101"))).toBe("DER_TAG_UNEXPECTED");
  });

  it("refuses algorithm parameters, an empty present reduced tree and optional fields it does not support", () => {
    const code = (der: Uint8Array) => {
      const result = decodeEvidenceRecord(der);
      return result.ok ? "ok" : result.error.code;
    };
    // NULL parameters on the [0] AlgorithmIdentifier.
    const withNull = [
      "3074020101300d300b" + SHA256_OID,
      "3060305e305c",
      `a00d${SHA256_OID}0500`,
      "a246" + "3044" + `0420${ABC}0420${EMPTY}`,
      "3003020101",
    ].join("");
    expect(code(bytes(withNull))).toBe("RECORD_INVALID");
    // [2] present and empty.
    const emptyTree =
      `302c020101300d300b${SHA256_OID}3018301630 14a00b${SHA256_OID}a2003003020101`.replace(
        " ",
        "",
      );
    expect(code(bytes(emptyTree))).toBe("RECORD_INVALID");
    // cryptoInfos [0] after the algorithms.
    const crypto = KNOWN_ANSWER.replace(
      `300d300b${SHA256_OID}`,
      `300d300b${SHA256_OID}a000`,
    ).replace(/^3072/, "3074");
    expect(code(bytes(crypto))).toBe("FIELD_UNSUPPORTED");
  });

  it("refuses to encode a record that is not well-formed", () => {
    const bad = structuredClone(known);
    bad.archiveTimeStampSequence[0]![0]!.timeStamp = bytes("0403020101");
    expect(encodeEvidenceRecord(bad)).toMatchObject({ error: { code: "TIME_STAMP_INVALID" } });
    const short = structuredClone(known);
    short.archiveTimeStampSequence[0]![0]!.reducedHashtree = [[new Uint8Array(5)]];
    expect(encodeEvidenceRecord(short)).toMatchObject({
      error: { code: "REDUCED_HASHTREE_INVALID" },
    });
    const listed = structuredClone(known);
    listed.digestAlgorithms = ["sha-256", "sha-512"];
    expect(encodeEvidenceRecord(listed)).toMatchObject({ error: { code: "RECORD_INVALID" } });
    expect(encodeEvidenceRecord({ ...known, archiveTimeStampSequence: [] })).toMatchObject({
      ok: false,
    });
  });
});

describe("the instant each stamp must be valid at (RFC 4998 section 5.3)", () => {
  /** Like fakeVerifier, but a stamp of 2026 is from a TSA whose certificate ends on 2027-06-01. */
  const expiring: EvidenceRecordTimeStampVerifier = (token, expected, alg, validAt) => {
    const answer = fakeVerifier(token, expected, alg, validAt);
    if (!answer.ok) return answer;
    const expired =
      answer.value.genTime.startsWith("2026-") &&
      Date.parse(validAt) >= Date.parse("2027-06-01T00:00:00Z");
    return expired ? { ok: false, error: { code: "TSA_EXPIRED", messageKey: "x" } } : answer;
  };

  it("asks for each stamp at the genTime of the next and for the last at now", () => {
    const seen: string[] = [];
    const spy: EvidenceRecordTimeStampVerifier = (token, expected, alg, validAt) => {
      const answer = fakeVerifier(token, expected, alg, validAt);
      seen.push(`${answer.ok ? answer.value.genTime : "?"}@${validAt}`);
      return answer;
    };
    const record = timestampRenewed(
      timestampRenewed(firstRecord(), "2027-01-01T00:00:00Z"),
      "2028-01-01T00:00:00Z",
    );
    expect(verifyEvidenceRecord(record, HASHES, spy, NOW).ok).toBe(true);
    expect(seen).toEqual([
      `2028-01-01T00:00:00Z@${NOW}`,
      "2027-01-01T00:00:00Z@2028-01-01T00:00:00Z",
      "2026-01-01T00:00:00Z@2027-01-01T00:00:00Z",
    ]);
  });

  it("keeps a stamp valid after its certificate expired when a renewal covered it in time", () => {
    const renewed = timestampRenewed(firstRecord(), "2027-01-01T00:00:00Z");
    expect(verifyEvidenceRecord(renewed, HASHES, expiring, NOW).ok).toBe(true);
  });

  it("refuses a stamp whose certificate expired before any renewal covered it", () => {
    expect(verifyEvidenceRecord(firstRecord(), HASHES, expiring, NOW)).toMatchObject({
      ok: false,
      error: { code: "TIME_STAMP_REJECTED" },
    });
    const late = timestampRenewed(firstRecord(), "2027-07-01T00:00:00Z");
    expect(verifyEvidenceRecord(late, HASHES, expiring, NOW)).toMatchObject({
      ok: false,
      error: { code: "TIME_STAMP_REJECTED" },
    });
  });

  it("refuses a genTime after the verification time", () => {
    expect(
      verifyEvidenceRecord(firstRecord(), HASHES, fakeVerifier, "2025-12-31T23:59:59Z"),
    ).toMatchObject({ ok: false, error: { code: "TIME_NOT_MONOTONIC" } });
  });

  it("refuses days that do not exist, in now and in a genTime", () => {
    for (const now of ["2027-13-01T00:00:00Z", "2027-02-31T00:00:00Z", "2027-01-01T24:00:00Z"]) {
      expect(verifyEvidenceRecord(firstRecord(), HASHES, fakeVerifier, now)).toMatchObject({
        ok: false,
        error: { code: "GEN_TIME_INVALID" },
      });
    }
    const impossible = must(
      startEvidenceRecord(stamp("sha-256", HASHES["sha-256"]!, "2026-02-30T00:00:00Z")),
    );
    expect(verifyEvidenceRecord(impossible, HASHES, fakeVerifier, NOW)).toMatchObject({
      ok: false,
      error: { code: "GEN_TIME_INVALID" },
    });
    expect(evidenceRecordInstantMs("2028-02-29T12:00:00.5Z")).toBe(Date.UTC(2028, 1, 29, 12) + 500);
    expect(evidenceRecordInstantMs("2027-02-29T12:00:00Z")).toBeNull();
  });
});
