// EVID-KLIJENT-PROVJERA-SRV: consistency proofs (RFC 9162 §2.1.4) over the D-93 tree.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { evidenceLogLeafHash, evidenceLogRoot } from "../../domain/index.ts";
import {
  evidenceLogConsistencyProof,
  MAX_CONSISTENCY_PROOF_LENGTH,
  verifyEvidenceLogConsistency,
} from "./consistency.ts";

async function leavesOf(count: number): Promise<Uint8Array[]> {
  const leaves: Uint8Array[] = [];
  for (let n = 0; n < count; n += 1) {
    leaves.push(await evidenceLogLeafHash(createHash("sha256").update(`invented ${n}`).digest()));
  }
  return leaves;
}

async function check(leaves: Uint8Array[], m: number, proof: Uint8Array[]) {
  return verifyEvidenceLogConsistency({
    firstSize: m,
    firstRoot: await evidenceLogRoot(leaves.slice(0, m)),
    secondSize: leaves.length,
    secondRoot: await evidenceLogRoot(leaves),
    proof,
  });
}

describe("evidence log consistency proof", () => {
  it("verifies for every pair of sizes up to 24, and fails with any hash flipped", async () => {
    const all = await leavesOf(24);
    for (let n = 1; n <= all.length; n += 1) {
      const leaves = all.slice(0, n);
      for (let m = 0; m <= n; m += 1) {
        const proof = await evidenceLogConsistencyProof(leaves, m);
        expect(await check(leaves, m, proof)).toBe(true);
        for (let i = 0; i < proof.length; i += 1) {
          const bad = proof.map((p) => new Uint8Array(p));
          bad[i]![0] = bad[i]![0]! ^ 1;
          expect(await check(leaves, m, bad)).toBe(false);
        }
      }
    }
  });

  it("gives the RFC 9162 path for 3 of 7: the hashes the client cannot compute itself", async () => {
    const leaves = await leavesOf(7);
    const root = (a: number, b: number) => evidenceLogRoot(leaves.slice(a, b));
    // SUBPROOF(3, D[0:7], true) = SUBPROOF(3, D[0:4], true) : MTH(D[4:7])
    //   = SUBPROOF(1, D[2:4], false) : MTH(D[0:2]) : MTH(D[4:7])
    //   = MTH(D[2:3]) : MTH(D[3:4]) : MTH(D[0:2]) : MTH(D[4:7])
    const expected = [await root(2, 3), await root(3, 4), await root(0, 2), await root(4, 7)];
    expect(await evidenceLogConsistencyProof(leaves, 3)).toEqual(expected);
  });

  it("does not let a proof for one first size pass for another, nor a changed history", async () => {
    const leaves = await leavesOf(13);
    const proof = await evidenceLogConsistencyProof(leaves, 5);
    expect(await check(leaves, 6, proof)).toBe(false);
    expect(await check(leaves, 4, proof)).toBe(false);
    // The first tree had another leaf 2: the second tree is not its extension.
    const rewritten = [...leaves];
    rewritten[2] = (await leavesOf(14))[13]!;
    expect(
      await verifyEvidenceLogConsistency({
        firstSize: 5,
        firstRoot: await evidenceLogRoot(rewritten.slice(0, 5)),
        secondSize: 13,
        secondRoot: await evidenceLogRoot(leaves),
        proof,
      }),
    ).toBe(false);
  });

  it("answers the empty proof for 0 and for the same size, and checks the roots then", async () => {
    const leaves = await leavesOf(6);
    expect(await evidenceLogConsistencyProof(leaves, 0)).toEqual([]);
    expect(await evidenceLogConsistencyProof(leaves, 6)).toEqual([]);
    expect(await check(leaves, 6, [])).toBe(true);
    const other = await leavesOf(7);
    expect(
      await verifyEvidenceLogConsistency({
        firstSize: 6,
        firstRoot: await evidenceLogRoot(other),
        secondSize: 6,
        secondRoot: await evidenceLogRoot(leaves),
        proof: [],
      }),
    ).toBe(false);
  });

  it("throws on a first size outside the tree; a malformed check is false, never a throw", async () => {
    const leaves = await leavesOf(4);
    await expect(evidenceLogConsistencyProof(leaves, 5)).rejects.toThrow("outside");
    await expect(evidenceLogConsistencyProof(leaves, -1)).rejects.toThrow("outside");
    await expect(evidenceLogConsistencyProof(leaves, 1.5)).rejects.toThrow("outside");
    await expect(evidenceLogConsistencyProof([new Uint8Array(31)], 0)).rejects.toThrow("32 bytes");
    await expect(
      evidenceLogConsistencyProof([new Uint8Array(32), new Uint8Array(31)], 1),
    ).rejects.toThrow("32 bytes");
    const root = await evidenceLogRoot(leaves);
    const proof = await evidenceLogConsistencyProof(leaves, 3);
    const base = {
      firstSize: 3,
      firstRoot: await evidenceLogRoot(leaves.slice(0, 3)),
      secondSize: 4,
      secondRoot: root,
      proof,
    };
    expect(await verifyEvidenceLogConsistency(base)).toBe(true);
    for (const bad of [
      { ...base, secondSize: 2 },
      { ...base, firstSize: Number.NaN },
      { ...base, firstRoot: new Uint8Array(31) },
      { ...base, proof: [...proof, new Uint8Array(16)] },
      { ...base, proof: Array.from({ length: MAX_CONSISTENCY_PROOF_LENGTH + 1 }, () => root) },
      { ...base, proof: null },
      { ...base, proof: [] },
    ]) {
      expect(await verifyEvidenceLogConsistency(bad as never)).toBe(false);
    }
  });
});
