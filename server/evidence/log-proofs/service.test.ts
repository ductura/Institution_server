// EVID-KLIJENT-PROVJERA-SRV: the service behind the evidence log routes, over
// a checkpoint the real job stores (createDailyCheckpointService) in the fake
// day-addressed store, invented entries and an ephemeral key.
import { createHash, generateKeyPairSync, sign } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  evidenceLogLeafHash,
  verifyEvidenceLogInclusion,
  type PublicVerificationKey,
  type Result,
} from "../../domain/index.ts";
import {
  createDailyCheckpointService,
  verifyCheckpointNote,
  type DailyRootEntry,
} from "../daily-root/index.ts";

import { verifyEvidenceLogConsistency } from "./consistency.ts";
import {
  createEvidenceLogProofs,
  dailyCheckpointDayKey,
  type EvidenceLogProofDeps,
} from "./service.ts";

const INSTITUTION = "0f0e0d0c-0b0a-4908-8706-050403020100";
const ORIGIN = "ductus.example/log";
const DAY = "2026-11-20";
const NEXT_DAY = "2026-11-21";
const OTHER_INSTITUTION = "1f0e0d0c-0b0a-4908-8706-050403020100";
const signal = new AbortController().signal;
const FIRST: DailyRootEntry[] = [entry(10, 5, "2026-11-19"), ...entries(3)];
const SECOND: DailyRootEntry[] = [
  ...FIRST,
  entry(20, 1, NEXT_DAY),
  entry(21, 2, NEXT_DAY),
  entry(22, 3, NEXT_DAY),
];
/** An invented entry: receipt `receipt-<n>` accepted `minute` minutes into `day`. */
function entry(n: number, minute = n, day = DAY): DailyRootEntry {
  return {
    receiptId: `receipt-${n}`,
    acceptedAt: new Date(Date.parse(`${day}T00:00:00.000Z`) + minute * 60_000).toISOString(),
    digest: createHash("sha256").update(`invented receipt ${n}`).digest("hex"),
  };
}
function entries(count: number): DailyRootEntry[] {
  return Array.from({ length: count }, (_, n) => entry(n));
}

/** An ephemeral Ed25519 signer, as the job's signing port. */
function createFakeSigner() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const value: PublicVerificationKey = {
    algorithm: "Ed25519",
    keyId: "log-proofs-test-key",
    keyVersion: "v1",
    encoding: "spki-der",
    keyBase64Url: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
  };
  return {
    publicKey,
    async sign(message: Uint8Array) {
      return {
        ok: true as const,
        value: {
          algorithm: "Ed25519" as const,
          keyId: value.keyId,
          keyVersion: value.keyVersion,
          signatureEncoding: "raw" as const,
          signatureBase64Url: sign(null, message, privateKey).toString("base64url"),
        },
      };
    },
    async publicVerificationKey(): Promise<Result<PublicVerificationKey>> {
      return { ok: true, value };
    },
  };
}

/** Day-addressed storage in memory: written once, read back exactly. */
function createFakeStore() {
  const objects = new Map<string, string>();
  const at = (i: { institutionId: string; group: string; dayKey: string }) =>
    `v2/${i.institutionId}/${i.group}/${i.dayKey}.json`;
  return {
    objects,
    async putDayAddressed(input: {
      institutionId: string;
      group: "evidence-daily-root";
      dayKey: string;
      canonicalPayload: string;
    }) {
      const key = at(input);
      if (objects.has(key)) return { status: "conflict" as const };
      objects.set(key, input.canonicalPayload);
      return { status: "stored" as const, storageRef: `memory:${key}` };
    },
    async readDayAddressed(input: { institutionId: string; group: string; dayKey: string }) {
      const text = objects.get(at(input));
      return text === undefined
        ? { status: "not_found" as const }
        : { status: "found" as const, bytes: new TextEncoder().encode(text) };
    },
  };
}

const hex = (h: string) => Uint8Array.from(Buffer.from(h, "hex"));

async function setup(overrides: Partial<EvidenceLogProofDeps> = {}) {
  const signer = createFakeSigner();
  const store = createFakeStore();
  let log = FIRST;
  const service = createDailyCheckpointService({
    institutionId: INSTITUTION,
    origin: ORIGIN,
    readEntries: async (_from, to) => log.filter((e) => Date.parse(e.acceptedAt) < to.getTime()),
    signer,
    store,
  });
  await service.build(DAY, signal);
  log = SECOND;
  await service.build(NEXT_DAY, signal);
  const reads: string[] = [];
  const deps: EvidenceLogProofDeps = {
    async readCheckpoint(institutionId, day) {
      reads.push(day);
      return store.readDayAddressed({
        institutionId,
        group: "evidence-daily-root",
        dayKey: dailyCheckpointDayKey(day),
      });
    },
    async readEntries(institutionId, from, to) {
      if (institutionId !== INSTITUTION) return [];
      return SECOND.filter((e) => {
        const t = Date.parse(e.acceptedAt);
        return t >= from.getTime() && t < to.getTime();
      });
    },
    async readKeys() {
      const key = await signer.publicVerificationKey();
      return key.ok ? [key.value] : null;
    },
    now: () => new Date("2026-11-22T09:00:00.000Z"),
    ...overrides,
  };
  return { proofs: createEvidenceLogProofs(deps), signer, store, reads };
}

describe("evidence log proofs: inclusion", () => {
  it("proves a receipt digest in the newest checkpoint; the proof and the note verify", async () => {
    const { proofs, signer, reads } = await setup();
    const target = SECOND[4]!;
    const answer = await proofs.inclusion(INSTITUTION, target.digest, null);
    if (answer.status !== "ok") throw new Error(answer.status);
    expect(reads).toEqual([NEXT_DAY]);
    expect(answer.checkpoint).toMatchObject({ day: NEXT_DAY, treeSize: 7 });
    const raw = signer.publicKey.export({ format: "jwk" }).x!;
    const note = verifyCheckpointNote(answer.checkpoint.note, {
      origin: ORIGIN,
      publicKey: Uint8Array.from(Buffer.from(raw, "base64url")),
    });
    expect(note).toMatchObject({ ok: true, treeSize: 7 });
    expect(
      await verifyEvidenceLogInclusion({
        leafHash: await evidenceLogLeafHash(hex(target.digest)),
        index: answer.leafIndex,
        treeSize: answer.checkpoint.treeSize,
        proof: answer.auditPath.map(hex),
        root: hex(answer.checkpoint.rootHash),
      }),
    ).toBe(true);
  });

  it("proves against an asked day, and a digest of a later day is not in that tree", async () => {
    const { proofs } = await setup();
    const early = await proofs.inclusion(INSTITUTION, FIRST[0]!.digest, DAY);
    expect(early).toMatchObject({ status: "ok", checkpoint: { day: DAY, treeSize: 4 } });
    expect(await proofs.inclusion(INSTITUTION, SECOND[5]!.digest, DAY)).toEqual({
      status: "not_found",
    });
  });

  it("answers not_found for an unknown digest, another institution and a day not yet closed", async () => {
    const { proofs, reads } = await setup();
    expect(await proofs.inclusion(INSTITUTION, "a".repeat(64), null)).toEqual({
      status: "not_found",
    });
    expect(await proofs.inclusion(OTHER_INSTITUTION, SECOND[0]!.digest, null)).toEqual({
      status: "not_found",
    });
    reads.length = 0;
    expect(await proofs.inclusion(INSTITUTION, SECOND[0]!.digest, "2026-11-22")).toEqual({
      status: "not_found",
    });
    expect(reads).toEqual([]);
  });

  it("refuses a malformed digest or day before any read", async () => {
    const { proofs, reads } = await setup();
    reads.length = 0;
    for (const digest of ["", "A".repeat(64), "a".repeat(63), `${"a".repeat(64)}\n`]) {
      expect(await proofs.inclusion(INSTITUTION, digest, null)).toEqual({
        status: "invalid_input",
      });
    }
    expect(await proofs.inclusion(INSTITUTION, SECOND[0]!.digest, "2026-02-30")).toEqual({
      status: "not_found",
    });
    expect(reads).toEqual([]);
  });

  it("never proves against a log that differs from the signed note", async () => {
    const changed = SECOND.map((e, i) => (i === 2 ? { ...e, digest: "b".repeat(64) } : e));
    const added = [...SECOND, entry(23, 4, NEXT_DAY)];
    for (const log of [changed, added, SECOND.slice(1), [{ receiptId: "x" }]]) {
      const { proofs } = await setup({ readEntries: async () => log });
      expect(await proofs.inclusion(INSTITUTION, SECOND[0]!.digest, NEXT_DAY)).toEqual({
        status: "unavailable",
        stage: "log",
      });
    }
    const thrown = await setup({ readEntries: async () => Promise.reject(new Error("down")) });
    expect(await thrown.proofs.inclusion(INSTITUTION, SECOND[0]!.digest, null)).toEqual({
      status: "unavailable",
      stage: "log",
    });
  });

  it("is unavailable without a log reader, and when the stored checkpoint cannot be trusted", async () => {
    const pending = await setup({ readEntries: null });
    expect(await pending.proofs.inclusion(INSTITUTION, SECOND[0]!.digest, null)).toEqual({
      status: "unavailable",
      stage: "log",
    });
    const down = await setup({
      readCheckpoint: async () => ({ status: "unavailable", reason: "x" }),
    });
    expect(await down.proofs.inclusion(INSTITUTION, SECOND[0]!.digest, null)).toEqual({
      status: "unavailable",
      stage: "checkpoint",
    });
    const { store } = await setup();
    const key = `v2/${INSTITUTION}/evidence-daily-root/${dailyCheckpointDayKey(NEXT_DAY)}.json`;
    const moved = store.objects.get(key)!.replace(NEXT_DAY, "2026-11-18");
    const wrongDay = await setup({
      readCheckpoint: async () => ({ status: "found", bytes: new TextEncoder().encode(moved) }),
    });
    expect(await wrongDay.proofs.inclusion(INSTITUTION, SECOND[0]!.digest, NEXT_DAY)).toEqual({
      status: "unavailable",
      stage: "checkpoint",
    });
  });

  it("finds the newest checkpoint within the look-back, and not_found beyond it", async () => {
    const later = await setup({ now: () => new Date("2026-11-27T01:00:00.000Z") });
    const answer = await later.proofs.inclusion(INSTITUTION, SECOND[0]!.digest, null);
    expect(answer).toMatchObject({ status: "ok", checkpoint: { day: NEXT_DAY } });
    expect(later.reads).toEqual([
      "2026-11-26",
      "2026-11-25",
      "2026-11-24",
      "2026-11-23",
      "2026-11-22",
      NEXT_DAY,
    ]);
    const tooLate = await setup({ now: () => new Date("2026-12-10T01:00:00.000Z") });
    expect(await tooLate.proofs.inclusion(INSTITUTION, SECOND[0]!.digest, null)).toEqual({
      status: "not_found",
    });
  });
});

describe("evidence log proofs: consistency", () => {
  it("proves that the earlier checkpoint is a prefix of the newest one", async () => {
    const { proofs } = await setup();
    const first = await proofs.consistency(INSTITUTION, 0, DAY);
    if (first.status !== "ok") throw new Error(first.status);
    expect(first.proof).toEqual([]);
    const answer = await proofs.consistency(INSTITUTION, first.checkpoint.treeSize, null);
    if (answer.status !== "ok") throw new Error(answer.status);
    expect(answer).toMatchObject({ firstSize: 4, checkpoint: { day: NEXT_DAY, treeSize: 7 } });
    expect(
      await verifyEvidenceLogConsistency({
        firstSize: 4,
        firstRoot: hex(first.checkpoint.rootHash),
        secondSize: 7,
        secondRoot: hex(answer.checkpoint.rootHash),
        proof: answer.proof.map(hex),
      }),
    ).toBe(true);
  });

  it("gives the empty proof for the same size and conflict for a larger first size", async () => {
    const { proofs } = await setup();
    expect(await proofs.consistency(INSTITUTION, 7, null)).toMatchObject({
      status: "ok",
      proof: [],
    });
    const ahead = await proofs.consistency(INSTITUTION, 8, null);
    expect(ahead).toMatchObject({ status: "conflict", checkpoint: { treeSize: 7 } });
  });

  it("refuses a malformed size and answers not_found for another institution", async () => {
    const { proofs } = await setup();
    for (const size of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(await proofs.consistency(INSTITUTION, size, null)).toEqual({
        status: "invalid_input",
      });
    }
    expect(await proofs.consistency(OTHER_INSTITUTION, 1, null)).toEqual({ status: "not_found" });
  });
});

describe("evidence log proofs: keys", () => {
  it("answers the signing keys", async () => {
    const { proofs, signer } = await setup();
    const key = await signer.publicVerificationKey();
    expect(await proofs.keys()).toEqual({ status: "ok", keys: [key.ok && key.value] });
  });

  it("is unavailable for no key, a malformed or repeated key, or a failing reader", async () => {
    const { signer } = await setup();
    const key = await signer.publicVerificationKey();
    const good = key.ok ? key.value : null;
    for (const readKeys of [
      async () => null,
      async () => [],
      async () => [{ ...good, keyBase64Url: "" }],
      async () => [{ ...good, privateKey: "x" }],
      async () => [good, good],
      async () => Promise.reject(new Error("kms")),
    ]) {
      const { proofs } = await setup({ readKeys });
      expect(await proofs.keys()).toEqual({ status: "unavailable", stage: "keys" });
    }
  });
});
