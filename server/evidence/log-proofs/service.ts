// EVID-KLIJENT-PROVJERA-SRV: what a client needs to check the evidence log
// itself (RFC 9162): the signed daily checkpoint of the caller's institution,
// the inclusion proof of one receipt digest in it, the consistency proof from
// a tree size the client already holds, and the public signing keys.
//
// Nothing is answered that this module has not checked: the stored record
// must decode and name the day asked for, its note must parse, and the log
// read from the reader must give exactly the note's size and root before any
// proof is built; every proof is verified before it leaves. The note's
// signature is the client's to check with the keys route (the origin of the
// note is not configured on this server); a stored note that does not match
// the log is `unavailable`, never a proof against another root.
import {
  evidenceLogInclusionProof,
  evidenceLogLeafHash,
  evidenceLogRoot,
  isPublicVerificationKey,
  verifyEvidenceLogInclusion,
  type PublicVerificationKey,
} from "../../domain/index.ts";
import type { EvidencePayloadReadResult } from "../../external/storage/index.ts";
import {
  dailyCheckpointObjectHash,
  DAY_MS,
  dayOf,
  dayStart,
  decodeDailyCheckpoint,
  parseSignedCheckpointNote,
  readCheckpointEntries,
} from "../daily-root/index.ts";

import { evidenceLogConsistencyProof, verifyEvidenceLogConsistency } from "./consistency.ts";

/**
 * The day key under which the worker stores a day's checkpoint
 * (`dailyCheckpointObjectHash`, group evidence-daily-root), for the
 * composition root's reader over day-addressed storage.
 */
export const dailyCheckpointDayKey = (day: string): string => dailyCheckpointObjectHash(day);

/** How many days back, from yesterday, the latest checkpoint is looked for. */
export const LATEST_CHECKPOINT_LOOKBACK_DAYS = 8;
/** The most keys one answer carries. */
export const MAX_LOG_KEYS = 16;

/** The stored checkpoint record of one day of one institution (day-addressed storage). */
export type EvidenceLogCheckpointReader = (
  institutionId: string,
  day: string,
) => Promise<EvidencePayloadReadResult>;

/** Every log entry of the institution accepted in [from, to), any order; checked here. */
export type EvidenceLogEntriesReader = (
  institutionId: string,
  from: Date,
  to: Date,
) => Promise<unknown>;

/** The public keys the institution signs receipts and checkpoints with; null when unknown. */
export type EvidenceLogKeysReader = () => Promise<readonly unknown[] | null>;

export type EvidenceLogProofDeps = {
  readonly readCheckpoint: EvidenceLogCheckpointReader;
  /** null until the composition root has a reader of the log: inclusion and consistency are unavailable. */
  readonly readEntries: EvidenceLogEntriesReader | null;
  readonly readKeys: EvidenceLogKeysReader;
  readonly now: () => Date;
};

export type EvidenceLogCheckpoint = {
  readonly day: string;
  /** The signed note exactly as stored (C2SP signed note: text, blank line, signature lines). */
  readonly note: string;
  readonly treeSize: number;
  /** Lowercase hex of the note's root. */
  readonly rootHash: string;
};

export type EvidenceLogStage = "checkpoint" | "log" | "keys";
type Refused =
  | { readonly status: "not_found" }
  | { readonly status: "invalid_input" }
  | { readonly status: "unavailable"; readonly stage: EvidenceLogStage };

export type EvidenceLogInclusionAnswer =
  | {
      readonly status: "ok";
      readonly checkpoint: EvidenceLogCheckpoint;
      readonly leafIndex: number;
      readonly auditPath: readonly string[];
    }
  | Refused;

export type EvidenceLogConsistencyAnswer =
  | {
      readonly status: "ok";
      readonly checkpoint: EvidenceLogCheckpoint;
      readonly firstSize: number;
      readonly proof: readonly string[];
    }
  /** The client holds a larger tree than the checkpoint: the log cannot have shrunk. */
  | { readonly status: "conflict"; readonly checkpoint: EvidenceLogCheckpoint }
  | Refused;

export type EvidenceLogKeysAnswer =
  | { readonly status: "ok"; readonly keys: readonly PublicVerificationKey[] }
  | { readonly status: "unavailable"; readonly stage: "keys" };

export type EvidenceLogProofs = {
  inclusion(
    institutionId: string,
    digest: string,
    day: string | null,
  ): Promise<EvidenceLogInclusionAnswer>;
  consistency(
    institutionId: string,
    firstSize: number,
    day: string | null,
  ): Promise<EvidenceLogConsistencyAnswer>;
  keys(): Promise<EvidenceLogKeysAnswer>;
};

const SHA256_HEX = /^[0-9a-f]{64}$/u;
const unavailable = <S extends EvidenceLogStage>(stage: S) =>
  ({ status: "unavailable", stage }) as const;
const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
function fromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1)
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

type Located = { checkpoint: EvidenceLogCheckpoint } | Refused;
type Tree = {
  checkpoint: EvidenceLogCheckpoint;
  digests: string[];
  leaves: Uint8Array[];
  root: Uint8Array;
};

export function createEvidenceLogProofs(deps: EvidenceLogProofDeps): EvidenceLogProofs {
  /** The checkpoint of `day`, checked: the record names that day and its note parses. */
  async function checkpointOf(institutionId: string, day: string): Promise<Located> {
    const read = await deps.readCheckpoint(institutionId, day);
    if (read.status === "not_found") return { status: "not_found" };
    if (read.status !== "found") return unavailable("checkpoint");
    const record = decodeDailyCheckpoint(read.bytes);
    if (record === null || record.day !== day) return unavailable("checkpoint");
    const note = parseSignedCheckpointNote(record.note);
    if (note === null || note.signatures.length === 0) return unavailable("checkpoint");
    return {
      checkpoint: {
        day,
        note: record.note,
        treeSize: note.treeSize,
        rootHash: toHex(note.rootHash),
      },
    };
  }

  /** The asked day, or the newest stored one of the last days. Every read failure is unavailable. */
  async function locate(institutionId: string, day: string | null): Promise<Located> {
    if (day !== null) {
      const start = dayStart(day);
      // A day not yet closed has no checkpoint: the job closes a day after its midnight.
      if (start === null || start + DAY_MS > deps.now().getTime()) return { status: "not_found" };
      return checkpointOf(institutionId, day);
    }
    const today = dayStart(dayOf(deps.now().getTime()))!;
    for (let back = 1; back <= LATEST_CHECKPOINT_LOOKBACK_DAYS; back += 1) {
      const found = await checkpointOf(institutionId, dayOf(today - back * DAY_MS));
      if ("checkpoint" in found || found.status !== "not_found") return found;
    }
    return { status: "not_found" };
  }

  /** The log as the checkpoint saw it; any difference from its size or root is unavailable. */
  async function treeOf(
    institutionId: string,
    checkpoint: EvidenceLogCheckpoint,
  ): Promise<Tree | Refused> {
    if (deps.readEntries === null) return unavailable("log");
    const end = new Date(dayStart(checkpoint.day)! + DAY_MS);
    let value: unknown;
    try {
      value = await deps.readEntries(institutionId, new Date(0), end);
    } catch {
      return unavailable("log");
    }
    const entries = readCheckpointEntries(value, checkpoint.day);
    if (typeof entries === "string" || entries.length !== checkpoint.treeSize)
      return unavailable("log");
    const leaves: Uint8Array[] = [];
    for (const entry of entries) leaves.push(await evidenceLogLeafHash(fromHex(entry.digest)));
    const root = await evidenceLogRoot(leaves);
    if (toHex(root) !== checkpoint.rootHash) return unavailable("log");
    return { checkpoint, digests: entries.map((e) => e.digest), leaves, root };
  }

  return {
    async inclusion(institutionId, digest, day) {
      if (!SHA256_HEX.test(digest)) return { status: "invalid_input" };
      const located = await locate(institutionId, day);
      if (!("checkpoint" in located)) return located;
      const tree = await treeOf(institutionId, located.checkpoint);
      if (!("leaves" in tree)) return tree;
      const index = tree.digests.indexOf(digest);
      if (index < 0) return { status: "not_found" };
      const path = await evidenceLogInclusionProof(tree.leaves, index);
      const sound = await verifyEvidenceLogInclusion({
        leafHash: await evidenceLogLeafHash(fromHex(digest)),
        index,
        treeSize: tree.leaves.length,
        proof: path,
        root: tree.root,
      });
      if (!sound) return unavailable("log");
      return {
        status: "ok",
        checkpoint: tree.checkpoint,
        leafIndex: index,
        auditPath: path.map(toHex),
      };
    },

    async consistency(institutionId, firstSize, day) {
      if (!Number.isSafeInteger(firstSize) || firstSize < 0) return { status: "invalid_input" };
      const located = await locate(institutionId, day);
      if (!("checkpoint" in located)) return located;
      const { checkpoint } = located;
      if (firstSize > checkpoint.treeSize) return { status: "conflict", checkpoint };
      const tree = await treeOf(institutionId, checkpoint);
      if (!("leaves" in tree)) return tree;
      const proof = await evidenceLogConsistencyProof(tree.leaves, firstSize);
      const sound = await verifyEvidenceLogConsistency({
        firstSize,
        firstRoot: await evidenceLogRoot(tree.leaves.slice(0, firstSize)),
        secondSize: tree.leaves.length,
        secondRoot: tree.root,
        proof,
      });
      if (!sound) return unavailable("log");
      return { status: "ok", checkpoint, firstSize, proof: proof.map(toHex) };
    },

    async keys() {
      let read: readonly unknown[] | null;
      try {
        read = await deps.readKeys();
      } catch {
        return unavailable("keys");
      }
      if (!Array.isArray(read) || read.length === 0 || read.length > MAX_LOG_KEYS) {
        return unavailable("keys");
      }
      const keys: PublicVerificationKey[] = [];
      for (const key of read as readonly unknown[]) {
        if (!isPublicVerificationKey(key) || keys.some((k) => k.keyId === key.keyId)) {
          return unavailable("keys");
        }
        const { algorithm, keyId, keyVersion, encoding, keyBase64Url } = key;
        keys.push({ algorithm, keyId, keyVersion, encoding, keyBase64Url });
      }
      return { status: "ok", keys };
    },
  };
}
