// EVID-KLIJENT-PROVJERA-SRV: the consistency proof between two sizes of the
// evidence log (RFC 9162 §2.1.4) over the tree of D-93
// (server/domain/forensics/evidence-log-merkle.ts: leaf SHA-256(0x00 ‖ D),
// node SHA-256(0x01 ‖ left ‖ right), split at the largest power of two below
// the size). The domain module has the root and the inclusion proof; the
// consistency proof is here because only this area needs it on the server.
// Pure: no I/O, no clock; nodes are hashed with node:crypto (this area runs
// only on the server), leaves and roots with the domain module.
import { createHash } from "node:crypto";

import { evidenceLogRoot, EVIDENCE_LOG_HASH_BYTES } from "../../domain/index.ts";

/** The longest consistency proof of any safe size: two hashes per level, 53 levels. */
export const MAX_CONSISTENCY_PROOF_LENGTH = 106;

const NODE_PREFIX = 0x01;

async function hashNode(left: Uint8Array, right: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(
    createHash("sha256").update(Uint8Array.of(NODE_PREFIX)).update(left).update(right).digest(),
  );
}

/** The largest power of two strictly below n (n ≥ 2). */
function splitPoint(n: number): number {
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
}

/** MTH(D[start:end]) over leaf hashes in log order (end > start). */
function rangeRoot(leaves: readonly Uint8Array[], start: number, end: number): Promise<Uint8Array> {
  return evidenceLogRoot(leaves.slice(start, end));
}

/** SUBPROOF(m, D[start:end], b) of §2.1.4.1, appended to `out`. */
async function subproof(
  leaves: readonly Uint8Array[],
  m: number,
  start: number,
  end: number,
  whole: boolean,
  out: Uint8Array[],
): Promise<void> {
  const n = end - start;
  if (m === n) {
    if (!whole) out.push(await rangeRoot(leaves, start, end));
    return;
  }
  const k = splitPoint(n);
  if (m <= k) {
    await subproof(leaves, m, start, start + k, whole, out);
    out.push(await rangeRoot(leaves, start + k, end));
  } else {
    await subproof(leaves, m - k, start + k, end, false, out);
    out.push(await rangeRoot(leaves, start, start + k));
  }
}

/**
 * The consistency proof from the tree of the first `firstSize` leaves to the
 * tree of all `leafHashes` (PROOF(m, D[n]), §2.1.4.1). The proof from the
 * empty tree and to a tree of the same size is empty. Throws on a size
 * outside 0 … n or a leaf hash that is not 32 bytes.
 */
export async function evidenceLogConsistencyProof(
  leafHashes: readonly Uint8Array[],
  firstSize: number,
): Promise<Uint8Array[]> {
  if (!Array.isArray(leafHashes)) throw new Error("evidence-log: leaf hashes must be a list");
  const n = leafHashes.length;
  if (!Number.isSafeInteger(firstSize) || firstSize < 0 || firstSize > n) {
    throw new Error("evidence-log: the first size is outside the tree");
  }
  // Copies, so a caller changing the list while the proof is built changes nothing.
  const leaves = Array.from(leafHashes as readonly unknown[], (leaf) => {
    if (!(leaf instanceof Uint8Array) || leaf.length !== EVIDENCE_LOG_HASH_BYTES) {
      throw new Error("evidence-log: every leaf hash must be 32 bytes");
    }
    return new Uint8Array(leaf);
  });
  const proof: Uint8Array[] = [];
  if (firstSize === 0 || firstSize === n) return proof;
  await subproof(leaves, firstSize, 0, n, true, proof);
  return proof;
}

export type EvidenceLogConsistency = {
  firstSize: number;
  firstRoot: Uint8Array;
  secondSize: number;
  secondRoot: Uint8Array;
  proof: readonly Uint8Array[];
};

const isHash = (value: unknown): value is Uint8Array =>
  value instanceof Uint8Array && value.length === EVIDENCE_LOG_HASH_BYTES;

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i += 1) difference |= left[i]! ^ right[i]!;
  return difference === 0;
}

async function checkConsistency(input: EvidenceLogConsistency): Promise<boolean> {
  const { firstSize, firstRoot, secondSize, secondRoot, proof } = input;
  if (!Number.isSafeInteger(firstSize) || !Number.isSafeInteger(secondSize)) return false;
  if (firstSize < 0 || secondSize < firstSize) return false;
  if (!isHash(firstRoot) || !isHash(secondRoot) || !Array.isArray(proof)) return false;
  if (proof.length > MAX_CONSISTENCY_PROOF_LENGTH) return false;
  const path = Array.from(proof as readonly unknown[], (p) =>
    isHash(p) ? new Uint8Array(p) : null,
  );
  if (path.some((p) => p === null)) return false;
  const hashes = path as Uint8Array[];
  // The empty tree is consistent with every tree; the same size only with the same root.
  if (firstSize === 0) return hashes.length === 0;
  if (firstSize === secondSize) return hashes.length === 0 && sameBytes(firstRoot, secondRoot);
  if (hashes.length === 0) return false;

  // §2.1.4.2: a first tree whose size is a power of two is itself a node of the second.
  let power = 1;
  while (power < firstSize) power *= 2;
  if (power === firstSize) hashes.unshift(new Uint8Array(firstRoot));
  let fn = firstSize - 1;
  let sn = secondSize - 1;
  while (fn % 2 === 1) {
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  let fr = hashes[0]!;
  let sr = hashes[0]!;
  for (const c of hashes.slice(1)) {
    if (sn === 0) return false;
    if (fn % 2 === 1 || fn === sn) {
      fr = await hashNode(c, fr);
      sr = await hashNode(c, sr);
      while (fn % 2 === 0 && fn !== 0) {
        fn = Math.floor(fn / 2);
        sn = Math.floor(sn / 2);
      }
    } else {
      sr = await hashNode(sr, c);
    }
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  return sn === 0 && sameBytes(fr, firstRoot) && sameBytes(sr, secondRoot);
}

/**
 * Checks a consistency proof (§2.1.4.2): true only when the tree of
 * `firstSize` with `firstRoot` is a prefix of the tree of `secondSize` with
 * `secondRoot`. Both sizes and roots must come from signed checkpoints the
 * caller holds, never from the proof's sender. A malformed input of any kind
 * is false, never an exception. Halving uses
 * division, not bit shifts, so sizes above 2^32 stay exact.
 */
export async function verifyEvidenceLogConsistency(
  input: EvidenceLogConsistency,
): Promise<boolean> {
  try {
    return await checkConsistency(input);
  } catch {
    return false;
  }
}
