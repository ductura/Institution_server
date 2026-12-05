// EVID-KLIJENT-PROVJERA-SRV: the evidence log routes in the dev fake server. An invented log of
// seven receipts over two days (2026-11-20 and 2026-11-21), its two daily checkpoints signed by
// an ephemeral Ed25519 key made at load, and every answer computed once by the real service
// (server/evidence/log-proofs), so the proofs and the note verify like the server's. The fake's
// clock for the log is 2026-11-22: without `day` the newest checkpoint is 2026-11-21.
import { createHash, generateKeyPairSync, sign } from "node:crypto";

import {
  createDailyCheckpointService,
  type DailyRootEntry,
} from "../../../server/evidence/daily-root/index.ts";
import { createEvidenceLogProofs, dailyCheckpointDayKey } from "../../../server/evidence/index.ts";
import type { PublicVerificationKey } from "../../../server/domain/index.ts";
import type { Handlers } from "./server.ts";

const INSTITUTION = "00000000-0000-4000-8000-00000e100001";
export const DEV_LOG_DAYS = ["2026-11-20", "2026-11-21"] as const;
const [FIRST_DAY, SECOND_DAY] = DEV_LOG_DAYS;

function entry(n: number, minute: number, day: string): DailyRootEntry {
  return {
    receiptId: `izmisljena-potvrda-${n}`,
    acceptedAt: new Date(Date.parse(`${day}T00:00:00.000Z`) + minute * 60_000).toISOString(),
    digest: createHash("sha256").update(`izmisljena potvrda ${n}`).digest("hex"),
  };
}

/** The invented log, in acceptance order. */
export const DEV_LOG: readonly DailyRootEntry[] = [
  entry(0, 5, "2026-11-19"),
  entry(1, 1, FIRST_DAY),
  entry(2, 2, FIRST_DAY),
  entry(3, 3, FIRST_DAY),
  entry(4, 1, SECOND_DAY),
  entry(5, 2, SECOND_DAY),
  entry(6, 3, SECOND_DAY),
];

const through = (to: Date) => DEV_LOG.filter((e) => Date.parse(e.acceptedAt) < to.getTime());

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const KEY: PublicVerificationKey = {
  algorithm: "Ed25519",
  keyId: "izmisljeni-kljuc-ustanove",
  keyVersion: "v1",
  encoding: "spki-der",
  keyBase64Url: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
};
const objects = new Map<string, string>();
const checkpoints = createDailyCheckpointService({
  institutionId: INSTITUTION,
  origin: "ductus.example/log",
  readEntries: async (_from, to) => through(to),
  signer: {
    async sign(message) {
      const signatureBase64Url = sign(null, message, privateKey).toString("base64url");
      return {
        ok: true,
        value: {
          algorithm: "Ed25519",
          keyId: KEY.keyId,
          keyVersion: KEY.keyVersion,
          signatureEncoding: "raw",
          signatureBase64Url,
        },
      };
    },
    async publicVerificationKey() {
      return { ok: true, value: KEY };
    },
  },
  store: {
    async putDayAddressed(input) {
      objects.set(input.dayKey, input.canonicalPayload);
      return { status: "stored", storageRef: `memory:${input.dayKey}` };
    },
  },
});
for (const day of DEV_LOG_DAYS) await checkpoints.build(day, new AbortController().signal);

const proofs = createEvidenceLogProofs({
  async readCheckpoint(_institution, day) {
    const text = objects.get(dailyCheckpointDayKey(day));
    return text === undefined
      ? { status: "not_found" }
      : { status: "found", bytes: new TextEncoder().encode(text) };
  },
  async readEntries(_institution, from, to) {
    return through(to).filter((e) => Date.parse(e.acceptedAt) >= from.getTime());
  },
  async readKeys() {
    return [KEY];
  },
  now: () => new Date(`2026-11-22T09:00:00.000Z`),
});

// Every answer the fake gives, computed once: per day (none, or one of the two) and digest or size.
const DAY_CHOICES = [null, ...DEV_LOG_DAYS] as const;
const INCLUSION = new Map<string, Awaited<ReturnType<typeof proofs.inclusion>>>();
const CONSISTENCY = new Map<string, Awaited<ReturnType<typeof proofs.consistency>>>();
for (const day of DAY_CHOICES) {
  for (const { digest } of DEV_LOG) {
    INCLUSION.set(`${day}|${digest}`, await proofs.inclusion(INSTITUTION, digest, day));
  }
  for (let size = 0; size <= DEV_LOG.length; size += 1) {
    CONSISTENCY.set(`${day}|${size}`, await proofs.consistency(INSTITUTION, size, day));
  }
}

export const EVIDENCE_LOG_HANDLERS: Handlers = {
  "evidence.log-inclusion.get": ({ account, query }) => {
    if (account === null) return { error: "unauthorized" };
    const day = query.day ?? null;
    if (day !== null && !(DEV_LOG_DAYS as readonly string[]).includes(day)) {
      return { error: "not_found" };
    }
    const answer = INCLUSION.get(`${day}|${query.digest}`);
    if (answer === undefined || answer.status !== "ok") return { error: "not_found" };
    const { checkpoint, leafIndex, auditPath } = answer;
    return { status: 200, body: { checkpoint, leafIndex, auditPath: [...auditPath] } };
  },
  "evidence.log-consistency.get": ({ account, query }) => {
    if (account === null) return { error: "unauthorized" };
    const day = query.day ?? null;
    if (day !== null && !(DEV_LOG_DAYS as readonly string[]).includes(day)) {
      return { error: "not_found" };
    }
    const size = Number(query.firstSize);
    if (!Number.isSafeInteger(size)) return { error: "invalid_input" };
    if (size > DEV_LOG.length) return { error: "conflict" };
    const answer = CONSISTENCY.get(`${day}|${size}`);
    if (answer === undefined || answer.status === "conflict") return { error: "conflict" };
    if (answer.status !== "ok") return { error: "unavailable" };
    const { checkpoint, firstSize, proof } = answer;
    return { status: 200, body: { checkpoint, firstSize, proof: [...proof] } };
  },
  "evidence.log-keys.get": ({ account }) => {
    if (account === null) return { error: "unauthorized" };
    return { status: 200, body: { keys: [{ ...KEY }] } };
  },
};
