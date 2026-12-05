/**
 * RFC 4998 Evidence Record Syntax (ERS): the long-term archive form of a time
 * stamped data object. An Evidence Record is a sequence of chains of Archive
 * Time Stamps (ATS). Two renewals keep it provable while algorithms weaken:
 *
 * - timestamp renewal (RFC 4998 section 5.1): a new ATS is appended to the
 *   last chain; it stamps the hash of the `timeStamp` of the ATS before it;
 * - hash-tree renewal (section 5.2): a new chain starts with a newer hash
 *   algorithm; its first ATS stamps H(sort-concat(H(d), H(ATSSeq))), where
 *   ATSSeq is the DER encoding of the ArchiveTimeStampSequence so far.
 *
 * This file is pure: no I/O, no clock, no CMS. A time stamp is carried as the
 * DER bytes of its ContentInfo (only checked to be one well-formed SEQUENCE)
 * and judged by the injected verifier port, which also tells its genTime.
 *
 * Judgement calls (RFC 4998 leaves them open or ambiguous):
 * - `digestAlgorithm` [0] is always written and always required on reading,
 *   and every ATS of a chain has the same one;
 * - an AlgorithmIdentifier has no parameters (NULL parameters are refused), so
 *   that the DER form is unique and encode(decode(x)) is byte-exact;
 * - `cryptoInfos`, `encryptionInfo` and ATS `attributes` are refused, not skipped;
 * - the hash tree carries an odd node up one level unchanged (section 4.2); a
 *   leaf with no sibling at the bottom has a one-hash first list, which counts
 *   as the leaf itself, not as a hash of it;
 * - `digestAlgorithms` must list exactly the algorithms the chains use.
 */
import { createHash } from "node:crypto";

export const HASH_ALGORITHMS = ["sha-256", "sha-384", "sha-512", "sha3-256", "sha3-512"] as const;
export type HashAlgorithm = (typeof HASH_ALGORITHMS)[number];

/** Bounds of a decoded or encoded record; a larger one is refused, never truncated. */
export const MAX_EVIDENCE_RECORD_BYTES = 8 * 1024 * 1024;
export const MAX_EVIDENCE_RECORD_CHAINS = 32;
export const MAX_ARCHIVE_TIME_STAMPS_PER_CHAIN = 512;
export const MAX_ARCHIVE_TIME_STAMPS_TOTAL = 2048;
export const MAX_REDUCED_HASHTREE_LISTS = 64;
export const MAX_PARTIAL_HASHTREE_HASHES = 256;
export const MAX_TIME_STAMP_DER_BYTES = 256 * 1024;
export const MAX_ARCHIVE_TREE_LEAVES = 1_000_000;

const ALGORITHM_INFO: Readonly<
  Record<HashAlgorithm, { node: string; size: number; oid: readonly number[] }>
> = {
  "sha-256": {
    node: "sha256",
    size: 32,
    oid: [0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01],
  },
  "sha-384": {
    node: "sha384",
    size: 48,
    oid: [0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x02],
  },
  "sha-512": {
    node: "sha512",
    size: 64,
    oid: [0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x03],
  },
  "sha3-256": {
    node: "sha3-256",
    size: 32,
    oid: [0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x08],
  },
  "sha3-512": {
    node: "sha3-512",
    size: 64,
    oid: [0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x0a],
  },
};

/** One ArchiveTimeStamp (RFC 4998 section 4.1). `reducedHashtree` is empty when the leaf is the root. */
export type ArchiveTimeStamp = {
  digestAlgorithm: HashAlgorithm;
  /** The PartialHashtree list; each list is the hashes of one node level. */
  reducedHashtree: Uint8Array[][];
  /** DER of the ContentInfo (TimeStampToken); one SEQUENCE TLV. */
  timeStamp: Uint8Array;
};
export type ArchiveTimeStampChain = ArchiveTimeStamp[];
export type EvidenceRecord = {
  version: 1;
  digestAlgorithms: HashAlgorithm[];
  archiveTimeStampSequence: ArchiveTimeStampChain[];
};

export type EvidenceRecordProblemCode =
  | "ALGORITHM_UNSUPPORTED"
  | "HASH_INVALID"
  | "HASHES_EMPTY"
  | "HASHES_TOO_MANY"
  | "REDUCED_HASHTREE_INVALID"
  | "LEAF_NOT_IN_FIRST_LIST"
  | "DER_MALFORMED"
  | "DER_LENGTH_NOT_MINIMAL"
  | "DER_TRAILING_BYTES"
  | "DER_TAG_UNEXPECTED"
  | "DER_TOO_LARGE"
  | "FIELD_UNSUPPORTED"
  | "RECORD_INVALID"
  | "TIME_STAMP_INVALID"
  | "TIME_STAMP_REJECTED"
  | "GEN_TIME_INVALID"
  | "TIME_NOT_MONOTONIC"
  | "DATA_OBJECT_HASH_MISSING";

export type EvidenceRecordResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: EvidenceRecordProblemCode; messageKey: string } };

function fail(code: EvidenceRecordProblemCode): {
  ok: false;
  error: { code: EvidenceRecordProblemCode; messageKey: string };
} {
  return { ok: false, error: { code, messageKey: `evidence.record.${code.toLowerCase()}` } };
}
const ok = <T>(value: T): EvidenceRecordResult<T> => ({ ok: true, value });

// ---------------------------------------------------------------- hashing

export function hashAlgorithmSize(alg: HashAlgorithm): number {
  return ALGORITHM_INFO[alg].size;
}

function isHashAlgorithm(value: unknown): value is HashAlgorithm {
  return typeof value === "string" && (HASH_ALGORITHMS as readonly string[]).includes(value);
}

/** The hash of the concatenation of `parts` under `alg`. */
export function hashWith(alg: HashAlgorithm, ...parts: readonly Uint8Array[]): Uint8Array {
  const hash = createHash(ALGORITHM_INFO[alg].node);
  for (const part of parts) hash.update(part);
  return new Uint8Array(hash.digest());
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const difference = a[i]! - b[i]!;
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

const equalBytes = (a: Uint8Array, b: Uint8Array): boolean => compareBytes(a, b) === 0;
const toHex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

/** RFC 4998 section 4.2: the hashes of a node in binary ascending order, concatenated and hashed. */
function nodeHash(alg: HashAlgorithm, values: readonly Uint8Array[]): Uint8Array {
  return hashWith(alg, ...[...values].sort(compareBytes));
}

const isHash = (value: unknown, alg: HashAlgorithm): value is Uint8Array =>
  value instanceof Uint8Array && value.length === ALGORITHM_INFO[alg].size;

// ------------------------------------------------------------- hash tree

export type ArchiveTimeStampTree = {
  /** The root: the digest the one time stamp of the tree covers. */
  root: Uint8Array;
  /** One entry per distinct input hash, in binary ascending order. */
  leaves: { hash: Uint8Array; reducedHashtree: Uint8Array[][] }[];
};

/**
 * Builds the hash tree (RFC 4998 section 4.2) over a set of hashes (duplicates
 * count once) and the reduced hash tree of each leaf (section 4.3). One hash
 * gives that hash as the root and an empty reduced tree.
 */
export function buildArchiveTimeStampTree(
  hashes: readonly Uint8Array[],
  alg: HashAlgorithm,
): EvidenceRecordResult<ArchiveTimeStampTree> {
  if (!isHashAlgorithm(alg)) return fail("ALGORITHM_UNSUPPORTED");
  if (hashes.length === 0) return fail("HASHES_EMPTY");
  if (hashes.length > MAX_ARCHIVE_TREE_LEAVES) return fail("HASHES_TOO_MANY");
  const distinct = new Map<string, Uint8Array>();
  for (const hash of hashes) {
    if (!isHash(hash, alg)) return fail("HASH_INVALID");
    distinct.set(toHex(hash), new Uint8Array(hash));
  }
  const sorted = [...distinct.values()].sort(compareBytes);
  if (sorted.length === 1)
    return ok({ root: sorted[0]!, leaves: [{ hash: sorted[0]!, reducedHashtree: [] }] });

  const lists: Uint8Array[][][] = sorted.map(() => []);
  // A node is its hash and the half-open range of leaves below it.
  let level = sorted.map((hash, index) => ({ hash, from: index, to: index + 1 }));
  let bottom = true;
  while (level.length > 1) {
    const next: typeof level = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i]!;
      const right = level[i + 1];
      if (right === undefined) {
        // Odd node: carried up unchanged. At the bottom the leaf still needs its first list.
        if (bottom) lists[left.from]!.push([left.hash]);
        next.push(left);
        continue;
      }
      for (let leaf = left.from; leaf < left.to; leaf += 1)
        lists[leaf]!.push(bottom ? [left.hash, right.hash].sort(compareBytes) : [right.hash]);
      for (let leaf = right.from; leaf < right.to; leaf += 1)
        lists[leaf]!.push(bottom ? [left.hash, right.hash].sort(compareBytes) : [left.hash]);
      next.push({ hash: nodeHash(alg, [left.hash, right.hash]), from: left.from, to: right.to });
    }
    level = next;
    bottom = false;
  }
  return ok({
    root: level[0]!.hash,
    leaves: sorted.map((hash, index) => ({ hash, reducedHashtree: lists[index]! })),
  });
}

/**
 * RFC 4998 section 4.3: the root a reduced hash tree gives for a leaf. The
 * first list must hold the leaf; each list is sorted, concatenated and hashed
 * (the running hash joins every list after the first). An empty tree has the
 * leaf as root; a one-hash first list is the leaf itself.
 */
export function rootOfReducedHashtree(
  leafHash: Uint8Array,
  reducedHashtree: readonly (readonly Uint8Array[])[],
  alg: HashAlgorithm,
): EvidenceRecordResult<Uint8Array> {
  if (!isHashAlgorithm(alg)) return fail("ALGORITHM_UNSUPPORTED");
  if (!isHash(leafHash, alg)) return fail("HASH_INVALID");
  if (reducedHashtree.length > MAX_REDUCED_HASHTREE_LISTS) return fail("REDUCED_HASHTREE_INVALID");
  for (const list of reducedHashtree) {
    if (list.length === 0 || list.length > MAX_PARTIAL_HASHTREE_HASHES)
      return fail("REDUCED_HASHTREE_INVALID");
    if (!list.every((hash) => isHash(hash, alg))) return fail("REDUCED_HASHTREE_INVALID");
  }
  const [first, ...rest] = reducedHashtree;
  if (first === undefined) return ok(new Uint8Array(leafHash));
  if (!first.some((hash) => equalBytes(hash, leafHash))) return fail("LEAF_NOT_IN_FIRST_LIST");
  let current = first.length === 1 ? new Uint8Array(first[0]!) : nodeHash(alg, first);
  for (const list of rest) current = nodeHash(alg, [current, ...list]);
  return ok(current);
}

// ------------------------------------------------------- renewal digests

/** Section 5.1: the hash of the DER `timeStamp` of an ATS, the digest the next ATS of the chain stamps. */
export function archiveTimeStampHash(timeStamp: Uint8Array, alg: HashAlgorithm): Uint8Array {
  return hashWith(alg, timeStamp);
}

/**
 * Section 5.2: the digest the first ATS of a new chain covers when the chain
 * renews the hash tree of `previous` (the chains so far). `dataObjectHash` is
 * H(d) under `alg`: the result is H(sort-concat(H(d), H(DER(ATSSeq)))).
 */
export function hashTreeRenewalInput(
  dataObjectHash: Uint8Array,
  previous: readonly ArchiveTimeStampChain[],
  alg: HashAlgorithm,
): EvidenceRecordResult<Uint8Array> {
  if (!isHashAlgorithm(alg)) return fail("ALGORITHM_UNSUPPORTED");
  if (!isHash(dataObjectHash, alg)) return fail("HASH_INVALID");
  const sequence = encodeArchiveTimeStampSequence(previous);
  if (!sequence.ok) return sequence;
  return ok(nodeHash(alg, [dataObjectHash, hashWith(alg, sequence.value)]));
}

// ------------------------------------------------------------------ DER

const TAG_INTEGER = 0x02;
const TAG_OCTET_STRING = 0x04;
const TAG_OID = 0x06;
const TAG_SEQUENCE = 0x30;
const TAG_DIGEST_ALGORITHM = 0xa0; // [0] IMPLICIT AlgorithmIdentifier
const TAG_ATTRIBUTES = 0xa1; // [1] IMPLICIT Attributes
const TAG_REDUCED_HASHTREE = 0xa2; // [2] IMPLICIT SEQUENCE OF PartialHashtree
const TAG_CRYPTO_INFOS = 0xa0; // [0] of the EvidenceRecord, refused
const TAG_ENCRYPTION_INFO = 0xa1; // [1] of the EvidenceRecord, refused

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function derLength(length: number): Uint8Array {
  if (length < 0x80) return Uint8Array.of(length);
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

function tlv(tag: number, ...content: readonly Uint8Array[]): Uint8Array {
  const body = concat(content);
  return concat([Uint8Array.of(tag), derLength(body.length), body]);
}

type Tlv = { tag: number; content: Uint8Array; end: number; whole: Uint8Array };

/** One strict DER element at `offset`, within `bytes`; DER_* problem otherwise. */
function readTlv(bytes: Uint8Array, offset: number): EvidenceRecordResult<Tlv> {
  if (offset + 2 > bytes.length) return fail("DER_MALFORMED");
  const tag = bytes[offset]!;
  if ((tag & 0x1f) === 0x1f) return fail("DER_MALFORMED");
  const first = bytes[offset + 1]!;
  let length: number;
  let header = 2;
  if (first < 0x80) {
    length = first;
  } else {
    const count = first & 0x7f;
    if (count === 0) return fail("DER_LENGTH_NOT_MINIMAL"); // indefinite
    if (count > 4) return fail("DER_TOO_LARGE");
    if (offset + 2 + count > bytes.length) return fail("DER_MALFORMED");
    length = 0;
    for (let i = 0; i < count; i += 1) length = length * 256 + bytes[offset + 2 + i]!;
    if (bytes[offset + 2] === 0 || length < 0x80) return fail("DER_LENGTH_NOT_MINIMAL");
    header = 2 + count;
  }
  if (length > MAX_EVIDENCE_RECORD_BYTES) return fail("DER_TOO_LARGE");
  const start = offset + header;
  if (start + length > bytes.length) return fail("DER_MALFORMED");
  return ok({
    tag,
    content: bytes.subarray(start, start + length),
    end: start + length,
    whole: bytes.subarray(offset, start + length),
  });
}

/** The elements of a constructed value; `tag` is checked on the container, not on the elements. */
function readAll(content: Uint8Array): EvidenceRecordResult<Tlv[]> {
  const items: Tlv[] = [];
  let offset = 0;
  while (offset < content.length) {
    const item = readTlv(content, offset);
    if (!item.ok) return item;
    items.push(item.value);
    offset = item.value.end;
  }
  return ok(items);
}

function expectTag(item: Tlv | undefined, tag: number): EvidenceRecordResult<Tlv> {
  if (item === undefined) return fail("DER_MALFORMED");
  return item.tag === tag ? ok(item) : fail("DER_TAG_UNEXPECTED");
}

function encodeAlgorithm(alg: HashAlgorithm, tag: number): Uint8Array {
  return tlv(tag, tlv(TAG_OID, Uint8Array.from(ALGORITHM_INFO[alg].oid)));
}

function decodeAlgorithm(item: Tlv): EvidenceRecordResult<HashAlgorithm> {
  const parts = readAll(item.content);
  if (!parts.ok) return parts;
  if (parts.value.length !== 1) return fail("RECORD_INVALID"); // no parameters, not even NULL
  const oid = expectTag(parts.value[0], TAG_OID);
  if (!oid.ok) return oid;
  const found = HASH_ALGORITHMS.find((alg) =>
    equalBytes(Uint8Array.from(ALGORITHM_INFO[alg].oid), oid.value.content),
  );
  return found === undefined ? fail("ALGORITHM_UNSUPPORTED") : ok(found);
}

/** `timeStamp` must be exactly one well-formed DER SEQUENCE TLV and nothing else. */
function checkTimeStamp(timeStamp: Uint8Array): EvidenceRecordResult<Uint8Array> {
  if (
    !(timeStamp instanceof Uint8Array) ||
    timeStamp.length === 0 ||
    timeStamp.length > MAX_TIME_STAMP_DER_BYTES
  )
    return fail("TIME_STAMP_INVALID");
  const item = readTlv(timeStamp, 0);
  if (!item.ok || item.value.tag !== TAG_SEQUENCE || item.value.end !== timeStamp.length)
    return fail("TIME_STAMP_INVALID");
  return ok(timeStamp);
}

/** Structure the type cannot hold: bounds, one algorithm per chain, the listed algorithms. */
function checkRecord(record: EvidenceRecord): EvidenceRecordResult<null> {
  const chains = record.archiveTimeStampSequence;
  if (record.version !== 1) return fail("RECORD_INVALID");
  if (chains.length === 0 || chains.length > MAX_EVIDENCE_RECORD_CHAINS)
    return fail("RECORD_INVALID");
  const used: HashAlgorithm[] = [];
  let total = 0;
  for (const chain of chains) {
    if (chain.length === 0 || chain.length > MAX_ARCHIVE_TIME_STAMPS_PER_CHAIN)
      return fail("RECORD_INVALID");
    total += chain.length;
    const alg = chain[0]!.digestAlgorithm;
    if (!isHashAlgorithm(alg)) return fail("ALGORITHM_UNSUPPORTED");
    if (!used.includes(alg)) used.push(alg);
    for (const stamp of chain) {
      if (stamp.digestAlgorithm !== alg) return fail("RECORD_INVALID");
      const stamped = checkTimeStamp(stamp.timeStamp);
      if (!stamped.ok) return stamped;
      if (stamp.reducedHashtree.length > MAX_REDUCED_HASHTREE_LISTS)
        return fail("REDUCED_HASHTREE_INVALID");
      for (const list of stamp.reducedHashtree) {
        if (list.length === 0 || list.length > MAX_PARTIAL_HASHTREE_HASHES)
          return fail("REDUCED_HASHTREE_INVALID");
        if (!list.every((hash) => isHash(hash, alg))) return fail("REDUCED_HASHTREE_INVALID");
      }
    }
  }
  if (total > MAX_ARCHIVE_TIME_STAMPS_TOTAL) return fail("RECORD_INVALID");
  const listed = record.digestAlgorithms;
  if (
    listed.length !== used.length ||
    !used.every((alg) => listed.includes(alg)) ||
    !listed.every(isHashAlgorithm)
  )
    return fail("RECORD_INVALID");
  return ok(null);
}

function encodeArchiveTimeStamp(stamp: ArchiveTimeStamp): Uint8Array {
  const parts = [encodeAlgorithm(stamp.digestAlgorithm, TAG_DIGEST_ALGORITHM)];
  if (stamp.reducedHashtree.length > 0)
    parts.push(
      tlv(
        TAG_REDUCED_HASHTREE,
        ...stamp.reducedHashtree.map((list) =>
          tlv(TAG_SEQUENCE, ...list.map((hash) => tlv(TAG_OCTET_STRING, hash))),
        ),
      ),
    );
  parts.push(stamp.timeStamp);
  return tlv(TAG_SEQUENCE, ...parts);
}

const encodeSequenceBody = (chains: readonly ArchiveTimeStampChain[]): Uint8Array =>
  tlv(
    TAG_SEQUENCE,
    ...chains.map((chain) => tlv(TAG_SEQUENCE, ...chain.map(encodeArchiveTimeStamp))),
  );

/** The distinct algorithms of the chains in order of first use, the canonical `digestAlgorithms`. */
export function digestAlgorithmsOf(chains: readonly ArchiveTimeStampChain[]): HashAlgorithm[] {
  const used: HashAlgorithm[] = [];
  for (const chain of chains) {
    const alg = chain[0]?.digestAlgorithm;
    if (alg !== undefined && !used.includes(alg)) used.push(alg);
  }
  return used;
}

/** DER of an ArchiveTimeStampSequence (what hash-tree renewal hashes). */
export function encodeArchiveTimeStampSequence(
  chains: readonly ArchiveTimeStampChain[],
): EvidenceRecordResult<Uint8Array> {
  const checked = checkRecord({
    version: 1,
    digestAlgorithms: digestAlgorithmsOf(chains),
    archiveTimeStampSequence: chains.map((chain) => [...chain]),
  });
  if (!checked.ok) return checked;
  const bytes = encodeSequenceBody(chains);
  return bytes.length > MAX_EVIDENCE_RECORD_BYTES ? fail("DER_TOO_LARGE") : ok(bytes);
}

export function encodeEvidenceRecord(record: EvidenceRecord): EvidenceRecordResult<Uint8Array> {
  const checked = checkRecord(record);
  if (!checked.ok) return checked;
  const bytes = tlv(
    TAG_SEQUENCE,
    tlv(TAG_INTEGER, Uint8Array.of(1)),
    tlv(TAG_SEQUENCE, ...record.digestAlgorithms.map((alg) => encodeAlgorithm(alg, TAG_SEQUENCE))),
    encodeSequenceBody(record.archiveTimeStampSequence),
  );
  return bytes.length > MAX_EVIDENCE_RECORD_BYTES ? fail("DER_TOO_LARGE") : ok(bytes);
}

function decodePartialHashtrees(content: Uint8Array): EvidenceRecordResult<Uint8Array[][]> {
  const lists = readAll(content);
  if (!lists.ok) return lists;
  if (lists.value.length === 0) return fail("RECORD_INVALID"); // absent, never present and empty
  const tree: Uint8Array[][] = [];
  for (const list of lists.value) {
    const checked = expectTag(list, TAG_SEQUENCE);
    if (!checked.ok) return checked;
    const hashes = readAll(list.content);
    if (!hashes.ok) return hashes;
    const row: Uint8Array[] = [];
    for (const hash of hashes.value) {
      const octets = expectTag(hash, TAG_OCTET_STRING);
      if (!octets.ok) return octets;
      row.push(new Uint8Array(hash.content));
    }
    tree.push(row);
  }
  return ok(tree);
}

function decodeArchiveTimeStamp(item: Tlv): EvidenceRecordResult<ArchiveTimeStamp> {
  const parts = readAll(item.content);
  if (!parts.ok) return parts;
  let index = 0;
  const first = parts.value[index];
  if (first?.tag === TAG_DIGEST_ALGORITHM) {
    index += 1;
  } else {
    return first === undefined ? fail("DER_MALFORMED") : fail("DER_TAG_UNEXPECTED");
  }
  const alg = decodeAlgorithm(first);
  if (!alg.ok) return alg;
  if (parts.value[index]?.tag === TAG_ATTRIBUTES) return fail("FIELD_UNSUPPORTED");
  let reducedHashtree: Uint8Array[][] = [];
  const treeItem = parts.value[index];
  if (treeItem?.tag === TAG_REDUCED_HASHTREE) {
    const tree = decodePartialHashtrees(treeItem.content);
    if (!tree.ok) return tree;
    reducedHashtree = tree.value;
    index += 1;
  }
  const stampItem = parts.value[index];
  const stamp = expectTag(stampItem, TAG_SEQUENCE);
  if (!stamp.ok) return stamp;
  if (index + 1 !== parts.value.length) return fail("DER_TRAILING_BYTES");
  const timeStamp = checkTimeStamp(new Uint8Array(stamp.value.whole));
  if (!timeStamp.ok) return timeStamp;
  return ok({ digestAlgorithm: alg.value, reducedHashtree, timeStamp: timeStamp.value });
}

function decodeChains(item: Tlv): EvidenceRecordResult<ArchiveTimeStampChain[]> {
  const chains = readAll(item.content);
  if (!chains.ok) return chains;
  const out: ArchiveTimeStampChain[] = [];
  for (const chain of chains.value) {
    const checked = expectTag(chain, TAG_SEQUENCE);
    if (!checked.ok) return checked;
    const stamps = readAll(chain.content);
    if (!stamps.ok) return stamps;
    const row: ArchiveTimeStamp[] = [];
    for (const stamp of stamps.value) {
      const tagged = expectTag(stamp, TAG_SEQUENCE);
      if (!tagged.ok) return tagged;
      const decoded = decodeArchiveTimeStamp(stamp);
      if (!decoded.ok) return decoded;
      row.push(decoded.value);
    }
    out.push(row);
  }
  return ok(out);
}

/** Exactly one top-level element covering all of `der`. */
function readWhole(der: Uint8Array): EvidenceRecordResult<Tlv> {
  if (!(der instanceof Uint8Array) || der.length === 0 || der.length > MAX_EVIDENCE_RECORD_BYTES)
    return fail(der instanceof Uint8Array && der.length > 0 ? "DER_TOO_LARGE" : "DER_MALFORMED");
  const top = readTlv(der, 0);
  if (!top.ok) return top;
  if (top.value.end !== der.length) return fail("DER_TRAILING_BYTES");
  return expectTag(top.value, TAG_SEQUENCE);
}

export function decodeArchiveTimeStampSequence(
  der: Uint8Array,
): EvidenceRecordResult<ArchiveTimeStampChain[]> {
  const top = readWhole(der);
  if (!top.ok) return top;
  const chains = decodeChains(top.value);
  if (!chains.ok) return chains;
  const checked = checkRecord({
    version: 1,
    digestAlgorithms: digestAlgorithmsOf(chains.value),
    archiveTimeStampSequence: chains.value,
  });
  return checked.ok ? chains : checked;
}

/** Strict DER reader of an EvidenceRecord: definite minimal lengths, no trailing bytes, no optional extras. */
export function decodeEvidenceRecord(der: Uint8Array): EvidenceRecordResult<EvidenceRecord> {
  const top = readWhole(der);
  if (!top.ok) return top;
  const parts = readAll(top.value.content);
  if (!parts.ok) return parts;
  const [versionItem, algorithmsItem, ...rest] = parts.value;
  const version = expectTag(versionItem, TAG_INTEGER);
  if (!version.ok) return version;
  if (version.value.content.length !== 1 || version.value.content[0] !== 1)
    return fail("RECORD_INVALID");
  const algorithms = expectTag(algorithmsItem, TAG_SEQUENCE);
  if (!algorithms.ok) return algorithms;
  const next = rest[0];
  if (next?.tag === TAG_CRYPTO_INFOS || next?.tag === TAG_ENCRYPTION_INFO)
    return fail("FIELD_UNSUPPORTED");
  const sequence = expectTag(next, TAG_SEQUENCE);
  if (!sequence.ok) return sequence;
  if (rest.length !== 1) return fail("DER_TRAILING_BYTES");
  const algorithmItems = readAll(algorithms.value.content);
  if (!algorithmItems.ok) return algorithmItems;
  const digestAlgorithms: HashAlgorithm[] = [];
  for (const entry of algorithmItems.value) {
    const tagged = expectTag(entry, TAG_SEQUENCE);
    if (!tagged.ok) return tagged;
    const alg = decodeAlgorithm(entry);
    if (!alg.ok) return alg;
    digestAlgorithms.push(alg.value);
  }
  const chains = decodeChains(sequence.value);
  if (!chains.ok) return chains;
  const record: EvidenceRecord = {
    version: 1,
    digestAlgorithms,
    archiveTimeStampSequence: chains.value,
  };
  const checked = checkRecord(record);
  return checked.ok ? ok(record) : checked;
}

// -------------------------------------------------------------- building

/** A record with its first ATS (chain 0); `digestAlgorithms` follows from the chains. */
export function startEvidenceRecord(first: ArchiveTimeStamp): EvidenceRecordResult<EvidenceRecord> {
  const record: EvidenceRecord = {
    version: 1,
    digestAlgorithms: [first.digestAlgorithm],
    archiveTimeStampSequence: [[first]],
  };
  const checked = checkRecord(record);
  return checked.ok ? ok(record) : checked;
}

/** What a timestamp renewal stamps: the hash of the last `timeStamp`, under the last chain's algorithm. */
export function timeStampRenewalInput(
  record: EvidenceRecord,
): EvidenceRecordResult<{ digestAlgorithm: HashAlgorithm; digest: Uint8Array }> {
  const chain = record.archiveTimeStampSequence.at(-1);
  const last = chain?.at(-1);
  if (last === undefined) return fail("RECORD_INVALID");
  return ok({
    digestAlgorithm: last.digestAlgorithm,
    digest: archiveTimeStampHash(last.timeStamp, last.digestAlgorithm),
  });
}

/** Timestamp renewal: appends `stamp` to the last chain. */
export function addTimeStampRenewal(
  record: EvidenceRecord,
  stamp: ArchiveTimeStamp,
): EvidenceRecordResult<EvidenceRecord> {
  const chains = record.archiveTimeStampSequence.map((chain) => [...chain]);
  const last = chains.at(-1);
  if (last === undefined) return fail("RECORD_INVALID");
  last.push(stamp);
  const next: EvidenceRecord = {
    version: 1,
    digestAlgorithms: digestAlgorithmsOf(chains),
    archiveTimeStampSequence: chains,
  };
  const checked = checkRecord(next);
  return checked.ok ? ok(next) : checked;
}

/** Hash-tree renewal: starts a new chain with `first`. */
export function addHashTreeRenewal(
  record: EvidenceRecord,
  first: ArchiveTimeStamp,
): EvidenceRecordResult<EvidenceRecord> {
  const chains = [...record.archiveTimeStampSequence.map((chain) => [...chain]), [first]];
  const next: EvidenceRecord = {
    version: 1,
    digestAlgorithms: digestAlgorithmsOf(chains),
    archiveTimeStampSequence: chains,
  };
  const checked = checkRecord(next);
  return checked.ok ? ok(next) : checked;
}

// ------------------------------------------------------------ verification

/**
 * The time-stamp port: checks the DER ContentInfo `tokenDer` over `expectedDigest`
 * (hashed with `alg`) and returns the time it attests. The domain never parses CMS.
 *
 * `validAt` is the instant at which the stamp must be valid (RFC 4998 section
 * 5.3): the genTime of the next Archive Time Stamp, or the verification time
 * for the last one. The port judges the TSA certificate path, its revocation
 * and the algorithms at that instant, never at the clock of the call, so a
 * stamp whose certificate expired after a later stamp covered it stays valid,
 * and a stamp made after its key or algorithm stopped being trusted does not.
 */
export type EvidenceRecordTimeStampVerifier = (
  tokenDer: Uint8Array,
  expectedDigest: Uint8Array,
  alg: HashAlgorithm,
  validAt: string,
) =>
  | { ok: true; value: { genTime: string } }
  | { ok: false; error: { code: string; messageKey: string } };

/** H(d) of the archived data object under each algorithm the record uses. */
export type DataObjectHashes = Readonly<Partial<Record<HashAlgorithm, Uint8Array>>>;

export type EvidenceRecordVerified = {
  chains: number;
  timeStamps: number;
  firstGenTime: string;
  lastGenTime: string;
};

const GEN_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/;

/**
 * Milliseconds of a UTC instant in the form above, or null. The form alone
 * lets through days that do not exist (month 13, February 31), which
 * Date.parse turns into NaN or moves to another day; here every field must
 * come back unchanged from the calendar (no rollover), and nothing is NaN.
 */
export function evidenceRecordInstantMs(text: unknown): number | null {
  if (typeof text !== "string") return null;
  const match = GEN_TIME.exec(text);
  if (match === null) return null;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  const back = new Date(ms);
  if (
    Number.isNaN(ms) ||
    back.getUTCFullYear() !== year ||
    back.getUTCMonth() !== month - 1 ||
    back.getUTCDate() !== day ||
    back.getUTCHours() !== hour ||
    back.getUTCMinutes() !== minute ||
    back.getUTCSeconds() !== second
  ) {
    return null;
  }
  return ms + Number(`0.${match[7] ?? "0"}`) * 1000;
}

/**
 * RFC 4998 section 5.3 over a decoded record: every ATS covers what it must
 * (the data object for the first, the previous ATS for timestamp renewal, the
 * data object and the earlier sequence for hash-tree renewal), its reduced
 * hash tree leads to the digest the time stamp covers, the port accepts the
 * stamp at the instant it must be valid, and the times never go back. The
 * stamps are judged from the last to the first: the last at `now`, each
 * earlier one at the genTime of the one after it, so trust flows back from
 * the present as section 5.3 requires. Never throws.
 */
export function verifyEvidenceRecord(
  record: EvidenceRecord,
  dataObjectHashes: DataObjectHashes,
  verifyTimeStamp: EvidenceRecordTimeStampVerifier,
  now: string,
): EvidenceRecordResult<EvidenceRecordVerified> {
  try {
    const nowMs = evidenceRecordInstantMs(now);
    if (nowMs === null) return fail("GEN_TIME_INVALID");
    const checked = checkRecord(record);
    if (!checked.ok) return checked;
    const chains = record.archiveTimeStampSequence;
    // Forward: what each stamp must cover. Pure hashing, no port call yet.
    const covered: { stamp: ArchiveTimeStamp; root: Uint8Array; alg: HashAlgorithm }[] = [];
    for (const [chainIndex, chain] of chains.entries()) {
      const alg = chain[0]!.digestAlgorithm;
      const dataHash = dataObjectHashes[alg];
      if (dataHash === undefined) return fail("DATA_OBJECT_HASH_MISSING");
      if (!isHash(dataHash, alg)) return fail("HASH_INVALID");
      for (const [index, stamp] of chain.entries()) {
        let leaf: Uint8Array;
        if (index > 0) {
          leaf = archiveTimeStampHash(chain[index - 1]!.timeStamp, alg);
        } else if (chainIndex === 0) {
          leaf = dataHash;
        } else {
          const input = hashTreeRenewalInput(dataHash, chains.slice(0, chainIndex), alg);
          if (!input.ok) return input;
          leaf = input.value;
        }
        const root = rootOfReducedHashtree(leaf, stamp.reducedHashtree, alg);
        if (!root.ok) return root;
        covered.push({ stamp, root: root.value, alg });
      }
    }
    // Backward: each stamp valid at the time of the next, the last at `now`.
    let validAt = now;
    let validAtMs = nowMs;
    let firstGenTime = "";
    let lastGenTime = "";
    for (let i = covered.length - 1; i >= 0; i -= 1) {
      const { stamp, root, alg } = covered[i]!;
      const attested = verifyTimeStamp(stamp.timeStamp, root, alg, validAt);
      if (!attested.ok) return fail("TIME_STAMP_REJECTED");
      const genTime = attested.value.genTime;
      const time = evidenceRecordInstantMs(genTime);
      if (time === null) return fail("GEN_TIME_INVALID");
      if (time > validAtMs) return fail("TIME_NOT_MONOTONIC");
      if (i === covered.length - 1) lastGenTime = genTime;
      firstGenTime = genTime;
      validAt = genTime;
      validAtMs = time;
    }
    return ok({ chains: chains.length, timeStamps: covered.length, firstGenTime, lastGenTime });
  } catch {
    return fail("RECORD_INVALID");
  }
}
