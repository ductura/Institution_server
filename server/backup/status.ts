// NF-O-KOPIJE-SRV (Ductus#2071): what the operator sees of the backups. One
// small journal of closed facts, kept by whoever makes a copy, tries a restore
// or skips a night, and read by the operator route. It holds no key, no path of
// the store, no address and no message: times, sizes, durations and closed words
// only. A journal that does not match this shape is unreadable, never half shown.
import { readFile } from "node:fs/promises";

import { BACKUP_SKIP_REASONS, type BackupSkipReason } from "./scheduler.ts";

/** The state of the offsite copy of the last set. */
export const OFFSITE_STATES = Object.freeze(["off", "verified", "failed"] as const);
export type OffsiteState = (typeof OFFSITE_STATES)[number];

export type BackupStatusJournal = {
  /** The last set that was complete (all databases and the manifest). */
  readonly lastSuccess: {
    readonly at: string;
    readonly bytes: number;
    readonly durationMs: number;
    readonly databases: number;
  } | null;
  /** Of the last set: off, sent and read back, or failed. Null before any set. */
  readonly offsite: { readonly state: OffsiteState; readonly at: string } | null;
  readonly lastFailure: { readonly at: string; readonly reason: BackupSkipReason } | null;
  /** The last restore proof (P-OPORAVAK, POGON-VRACANJE-*). */
  readonly lastRestore: {
    readonly at: string;
    readonly ok: boolean;
    readonly durationMs: number;
  } | null;
};

export const EMPTY_BACKUP_JOURNAL: BackupStatusJournal = Object.freeze({
  lastSuccess: null,
  offsite: null,
  lastFailure: null,
  lastRestore: null,
});

/** Where the journal is read from; null when none is configured on this server. */
export type BackupStatusSource = {
  readonly read: () => Promise<BackupStatusJournal | null>;
};

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function isInstant(value: unknown): value is string {
  return (
    typeof value === "string" && INSTANT.test(value) && new Date(value).toISOString() === value
  );
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function isRecord(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}

/** The journal as the file holds it, or null when it does not match the shape exactly. */
export function parseBackupJournal(value: unknown): BackupStatusJournal | null {
  if (!isRecord(value, ["lastSuccess", "offsite", "lastFailure", "lastRestore"])) return null;
  const { lastSuccess, offsite, lastFailure, lastRestore } = value;
  if (
    lastSuccess !== null &&
    !(
      isRecord(lastSuccess, ["at", "bytes", "durationMs", "databases"]) &&
      isInstant(lastSuccess.at) &&
      isCount(lastSuccess.bytes) &&
      isCount(lastSuccess.durationMs) &&
      isCount(lastSuccess.databases)
    )
  ) {
    return null;
  }
  if (
    offsite !== null &&
    !(
      isRecord(offsite, ["state", "at"]) &&
      (OFFSITE_STATES as readonly unknown[]).includes(offsite.state) &&
      isInstant(offsite.at)
    )
  ) {
    return null;
  }
  if (
    lastFailure !== null &&
    !(
      isRecord(lastFailure, ["at", "reason"]) &&
      isInstant(lastFailure.at) &&
      (BACKUP_SKIP_REASONS as readonly unknown[]).includes(lastFailure.reason)
    )
  ) {
    return null;
  }
  if (
    lastRestore !== null &&
    !(
      isRecord(lastRestore, ["at", "ok", "durationMs"]) &&
      isInstant(lastRestore.at) &&
      typeof lastRestore.ok === "boolean" &&
      isCount(lastRestore.durationMs)
    )
  ) {
    return null;
  }
  return value as BackupStatusJournal;
}

/** The journal after a complete set; a set that succeeded does not erase the last failure. */
export function withBackupSuccess(
  journal: BackupStatusJournal,
  set: { at: Date; bytes: number; durationMs: number; databases: number },
  offsite: OffsiteState,
): BackupStatusJournal {
  const at = set.at.toISOString();
  return {
    ...journal,
    lastSuccess: {
      at,
      bytes: set.bytes,
      durationMs: set.durationMs,
      databases: set.databases,
    },
    offsite: { state: offsite, at },
  };
}

/** The journal after a night that made no complete set. */
export function withBackupFailure(
  journal: BackupStatusJournal,
  at: Date,
  reason: BackupSkipReason,
): BackupStatusJournal {
  return { ...journal, lastFailure: { at: at.toISOString(), reason } };
}

/** The journal after a restore proof. */
export function withRestoreProof(
  journal: BackupStatusJournal,
  proof: { at: Date; ok: boolean; durationMs: number },
): BackupStatusJournal {
  return {
    ...journal,
    lastRestore: { at: proof.at.toISOString(), ok: proof.ok, durationMs: proof.durationMs },
  };
}

/**
 * The journal file at `path`. A missing file is a server that has recorded
 * nothing yet (the empty journal); a file that is not valid JSON of the exact
 * shape throws, so the route answers 503 rather than a made-up state.
 */
export function backupStatusFile(path: string): BackupStatusSource {
  return {
    async read() {
      let text: string;
      try {
        text = await readFile(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return EMPTY_BACKUP_JOURNAL;
        throw new Error("backup journal unreadable");
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error("backup journal invalid");
      }
      const journal = parseBackupJournal(parsed);
      if (journal === null) throw new Error("backup journal invalid");
      return journal;
    },
  };
}

/** DUCTURA_BACKUP_STATUS_FILE: the journal file; unset leaves the route at 404. */
export const BACKUP_STATUS_FILE_ENV = "DUCTURA_BACKUP_STATUS_FILE";

/** The source named by the environment, or null when none is set. */
export function backupStatusFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): BackupStatusSource | null {
  const path = env[BACKUP_STATUS_FILE_ENV];
  return path === undefined || path === "" ? null : backupStatusFile(path);
}
