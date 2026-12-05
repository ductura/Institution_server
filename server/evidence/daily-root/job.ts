// SRV-1311 (plan M3.9, B5), format v2 since M3.9-P05: the scheduled job of
// the daily checkpoint. Once a day, for the slot that starts at midnight UTC,
// it reads every evidence log entry accepted before the end of the day before
// through the reader port, computes the root of that cumulative log (D-93),
// signs the checkpoint note of the Ductus ADR 2026-11-02 §5 t. 4 with the key
// port and stores { day, format, note } through the storage port. A log with
// no entries gives tree size 0 and the root of the empty tree; it is not an
// error. The v1 builder (createDailyRootService) stays for records and
// fixtures of format v1; no job writes v1 any more. Since ISTR-2 step 3 the
// job then stamps the stored note with every configured TSA (timestamp.ts).
//
// The day is the slot's, never the clock's, so a second run of one slot
// gives the same record and the store answers `existing`. A second, different
// record for a day already stored is `conflict` and fails the job: the record
// of a day is never overwritten.
//
// The job registers itself through the schedule's registerScheduledJob (SRV-1303).
// As in server/session/purge-ended, the types below are the shapes of the
// schedule's, written out here: no production file outside the queue folder
// may name it (server/database/registry-boundary.test.ts).
import {
  canonicalizeJcs,
  ed25519KeyFromSpki,
  type PublicVerificationKey,
  type Result,
  type SignatureEnvelope,
} from "../../domain/index.ts";
import type {
  DayAddressedObjectStore,
  EvidencePayloadStore,
} from "../../external/storage/index.ts";

import {
  checkpointNoteKeyId,
  checkpointNoteText,
  isCheckpointOrigin,
  signedCheckpointNote,
} from "./checkpoint-note.ts";
import {
  DAILY_CHECKPOINT_FORMAT,
  dailyCheckpointBody,
  encodeDailyCheckpoint,
  readCheckpointEntries,
  verifyDailyCheckpoint,
  type DailyCheckpointRecord,
} from "./checkpoint.ts";
import {
  DAY_MS,
  dailyRootPayload,
  dailyRootPublicKey,
  dailyRootSigningInput,
  dayOf,
  dayStart,
  encodeDailyRoot,
  entriesOnDay,
  MAX_KEY_ID_LENGTH,
  readDailyRootEntries,
  sha256Hex,
  verifyDailyRoot,
  DAILY_ROOT_FORMAT,
  type DailyRootEntry,
  type DailyRootRecord,
} from "./daily-root.ts";
import { anchorDailyCheckpoint, type DailyAnchorDeps } from "./anchor.ts";
import { stampDailyCheckpoint, type DailyTimeStampDeps } from "./timestamp.ts";

export const DAILY_ROOT_JOB = "evidence_daily_root";
/** One slot a day, from midnight UTC. */
export const DAILY_ROOT_EVERY_MS = DAY_MS;
/** The object group of daily roots in the store: `v2/<institution>/evidence-daily-root/<sha256>.json`. */
export const DAILY_ROOT_OBJECT_GROUP = "evidence-daily-root";

/**
 * The reader port: the evidence log entries accepted in [from, to), in any
 * order. The worker's composition root gives the database adapter; tests give
 * fakes. What it returns is read and checked here, never trusted.
 */
export type DailyRootEntriesReader = (
  from: Date,
  to: Date,
  signal: AbortSignal,
) => Promise<unknown>;

/** The part of the signing port (SigningKeyProvider of external/keys) the job needs. */
export type DailyRootSigner = {
  sign(message: Uint8Array): Promise<Result<SignatureEnvelope>>;
  publicVerificationKey(): Promise<Result<PublicVerificationKey>>;
};

export type DailyRootBuildProblem =
  | "day_invalid"
  | "origin_invalid"
  | "note_too_large"
  | "entries_malformed"
  | "entry_outside_day"
  | "signing_unavailable"
  | "signer_not_ed25519"
  | "self_check_failed"
  | "daily_root_conflict"
  | "storage_invalid"
  | "storage_unavailable";

/** A failure of the job by a closed code; the schedule stores the code as the job's outcome. */
export class DailyRootError extends Error {
  readonly code: DailyRootBuildProblem;
  constructor(code: DailyRootBuildProblem) {
    super(code);
    this.name = "DailyRootError";
    this.code = code;
  }
}

export type StoredDailyRoot = {
  record: DailyRootRecord;
  bytes: Uint8Array<ArrayBuffer>;
  storageRef: string;
  stored: "stored" | "existing";
};

export type DailyRootDeps = {
  institutionId: string;
  readEntries: DailyRootEntriesReader;
  signer: DailyRootSigner;
  store: Pick<EvidencePayloadStore, "putImmutable">;
  /**
   * Turns a closed code into the error the job throws. The composition root
   * passes `(code) => new ScheduledJobError(code)`, so the schedule records the
   * code itself; by default a DailyRootError.
   */
  fail?: (code: DailyRootBuildProblem) => Error;
};

export type DailyCheckpointDeps = Omit<DailyRootDeps, "store"> & {
  /**
   * The origin of the institution's log and the name of its key (ADR §3 t. 3
   * and 4). It is never derived here; until the operator's host exists (ADR
   * §11, O1) only tests give one (`ductus.example/log`).
   */
  origin: string;
  /**
   * Witnesses and the publication outside our infrastructure (EVID-JAVNO-SIDRO);
   * null is none. Runs only with `timeStamps`, after them, over the same storage.
   */
  anchor?: DailyAnchorDeps | null;
} & (
    | {
        /**
         * The key of a checkpoint is derived from its day, not its bytes, so it is
         * stored day-addressed (ISTR-2-K3-POHRANA); a content-addressed store
         * refuses it.
         */
        store: Pick<DayAddressedObjectStore, "putDayAddressed">;
        /** No stamps: the CLI fixtures and checkpoint-only tests. */
        timeStamps?: null;
      }
    | {
        /** Stamps and gap records are day-addressed too; earlier ones are read back. */
        store: Pick<DayAddressedObjectStore, "putDayAddressed" | "readDayAddressed">;
        /**
         * The RFC 3161 stamps of the stored note (ISTR-2 step 3): the
         * time-stamper port (createDailyTimeStamper of external/tsa), the
         * configured TSA ids and the alarm. The composition root of a worker
         * with network access passes it.
         */
        timeStamps: DailyTimeStampDeps;
      }
  );

export type StoredDailyCheckpoint = {
  record: DailyCheckpointRecord;
  bytes: Uint8Array<ArrayBuffer>;
  treeSize: number;
  storageRef: string;
  stored: "stored" | "existing";
};

/** The shape of the schedule's ScheduledJobDefinition. */
export type DailyRootJob = {
  readonly name: string;
  readonly mode: "execute" | "dry-run";
  readonly everyMs: number;
  readonly candidates: (slot: Date, signal: AbortSignal) => Promise<number>;
  readonly execute: (slot: Date, signal: AbortSignal) => Promise<number>;
};

/** The shape of the schedule's registerScheduledJob. */
export type RegisterJob = (definition: DailyRootJob) => void;

/** The UTC day the slot that starts at `slot` closes: the day before it. */
export function dailyRootDay(slot: Date): string | null {
  const time = slot.getTime();
  if (!Number.isFinite(time) || time % DAY_MS !== 0 || time < DAY_MS) return null;
  return dayOf(time - DAY_MS);
}

/** The object key of a day: one object per day and institution, never overwritten. */
export function dailyRootObjectHash(day: string): string {
  return sha256Hex(`${DAILY_ROOT_FORMAT}\n${day}`);
}

/** The object key of a day in format v2: never the key of its v1 record, so v1 stays as stored. */
export function dailyCheckpointObjectHash(day: string): string {
  return sha256Hex(`${DAILY_CHECKPOINT_FORMAT}\n${day}`);
}

export type DailyRootService = {
  /** Reads, checks and orders the entries of `day`. */
  entriesOf(day: string, signal: AbortSignal): Promise<DailyRootEntry[]>;
  /** Builds, self-checks, signs and stores the record of `day`. */
  build(day: string, signal: AbortSignal): Promise<StoredDailyRoot>;
};

export function createDailyRootService(deps: DailyRootDeps): DailyRootService {
  const fail = (code: DailyRootBuildProblem): Error =>
    deps.fail ? deps.fail(code) : new DailyRootError(code);

  async function entriesOf(day: string, signal: AbortSignal): Promise<DailyRootEntry[]> {
    const start = dayStart(day);
    if (start === null) throw fail("day_invalid");
    const raw = await deps.readEntries(new Date(start), new Date(start + DAY_MS), signal);
    const entries = readDailyRootEntries(raw);
    if (entries === null) throw fail("entries_malformed");
    if (!entriesOnDay(entries, day)) throw fail("entry_outside_day");
    return entries;
  }

  async function build(day: string, signal: AbortSignal): Promise<StoredDailyRoot> {
    const entries = await entriesOf(day, signal);
    const key = await deps.signer.publicVerificationKey();
    if (!key.ok) throw fail("signing_unavailable");
    if (key.value.algorithm !== "Ed25519" || key.value.encoding !== "spki-der")
      throw fail("signer_not_ed25519");
    const keyId = key.value.keyId;
    if (keyId.length === 0 || keyId.length > MAX_KEY_ID_LENGTH) throw fail("signer_not_ed25519");

    const payload = await dailyRootPayload(day, entries, keyId);
    const signed = await deps.signer.sign(dailyRootSigningInput(payload));
    if (!signed.ok) throw fail("signing_unavailable");
    if (signed.value.algorithm !== "Ed25519" || signed.value.signatureEncoding !== "raw")
      throw fail("signer_not_ed25519");
    if (signed.value.keyId !== keyId) throw fail("self_check_failed");
    const record: DailyRootRecord = { ...payload, signature: signed.value.signatureBase64Url };
    const bytes = encodeDailyRoot(record);

    // A record is stored only once the key the port names verifies it over
    // the same entries: a wrong key or a broken signer stores nothing.
    const publicKey = dailyRootPublicKey(Buffer.from(key.value.keyBase64Url, "base64url"));
    const check = await verifyDailyRoot(bytes, entries, publicKey);
    if (!check.ok) throw fail("self_check_failed");

    const put = await deps.store.putImmutable({
      institutionId: deps.institutionId,
      evidencePackageId: DAILY_ROOT_OBJECT_GROUP,
      segmentHash: dailyRootObjectHash(day),
      canonicalPayload: canonicalizeJcs(record),
    });
    switch (put.status) {
      case "stored":
      case "existing":
        return { record, bytes, storageRef: put.storageRef, stored: put.status };
      case "conflict":
        throw fail("daily_root_conflict");
      case "invalid":
        throw fail("storage_invalid");
      case "unavailable":
        throw fail("storage_unavailable");
    }
  }

  return { entriesOf, build };
}

export type DailyCheckpointService = {
  /** Reads, checks and orders every entry accepted before the end of `day`. */
  entriesThrough(day: string, signal: AbortSignal): Promise<DailyRootEntry[]>;
  /** Builds, self-checks, signs and stores the checkpoint of `day`. */
  build(day: string, signal: AbortSignal): Promise<StoredDailyCheckpoint>;
};

export function createDailyCheckpointService(deps: DailyCheckpointDeps): DailyCheckpointService {
  const fail = (code: DailyRootBuildProblem): Error =>
    deps.fail ? deps.fail(code) : new DailyRootError(code);

  async function entriesThrough(day: string, signal: AbortSignal): Promise<DailyRootEntry[]> {
    const start = dayStart(day);
    if (start === null) throw fail("day_invalid");
    // The whole log as it stood at the end of the day: from the epoch.
    const raw = await deps.readEntries(new Date(0), new Date(start + DAY_MS), signal);
    // The bound of 1 000 000 entries is of the day, not of the whole log.
    const entries = readCheckpointEntries(raw, day);
    if (typeof entries === "string") throw fail(entries);
    return entries;
  }

  async function build(day: string, signal: AbortSignal): Promise<StoredDailyCheckpoint> {
    if (!isCheckpointOrigin(deps.origin)) throw fail("origin_invalid");
    const entries = await entriesThrough(day, signal);
    const key = await deps.signer.publicVerificationKey();
    if (!key.ok) throw fail("signing_unavailable");
    if (key.value.algorithm !== "Ed25519" || key.value.encoding !== "spki-der")
      throw fail("signer_not_ed25519");
    const keyId = key.value.keyId;
    if (keyId.length === 0 || keyId.length > MAX_KEY_ID_LENGTH) throw fail("signer_not_ed25519");
    const spki = new Uint8Array(Buffer.from(key.value.keyBase64Url, "base64url"));
    const raw = ed25519KeyFromSpki(spki);
    const publicKey = dailyRootPublicKey(spki);
    if (raw === null || publicKey === null) throw fail("signer_not_ed25519");

    const body = await dailyCheckpointBody(deps.origin, entries);
    // A text over 4096 bytes is refused before the key port is asked (ADR §5 t. 4).
    const text = checkpointNoteText(body);
    if (text === null) throw fail("note_too_large");
    const signed = await deps.signer.sign(new TextEncoder().encode(text));
    if (!signed.ok) throw fail("signing_unavailable");
    if (signed.value.algorithm !== "Ed25519" || signed.value.signatureEncoding !== "raw")
      throw fail("signer_not_ed25519");
    if (signed.value.keyId !== keyId) throw fail("self_check_failed");
    const signature = Buffer.from(signed.value.signatureBase64Url, "base64url");
    if (signature.byteLength !== 64) throw fail("self_check_failed");

    // The key ID of the note is derived from the origin and the key, never
    // taken from the port's key id (a KMS name is not a C2SP key ID).
    const note = signedCheckpointNote(
      text,
      deps.origin,
      checkpointNoteKeyId(deps.origin, raw),
      signature,
    );
    const record: DailyCheckpointRecord = { day, format: DAILY_CHECKPOINT_FORMAT, note };
    const bytes = encodeDailyCheckpoint(record);

    // Stored only once the key the port names verifies the note over the
    // same entries: a wrong key or a broken signer stores nothing.
    const check = await verifyDailyCheckpoint(bytes, entries, publicKey, deps.origin);
    if (!check.ok) throw fail("self_check_failed");

    const put = await deps.store.putDayAddressed({
      institutionId: deps.institutionId,
      group: DAILY_ROOT_OBJECT_GROUP,
      dayKey: dailyCheckpointObjectHash(day),
      // The same JCS text encodeDailyCheckpoint gives as bytes.
      canonicalPayload: canonicalizeJcs(record),
    });
    switch (put.status) {
      case "stored":
      case "existing":
        return {
          record,
          bytes,
          treeSize: body.treeSize,
          storageRef: put.storageRef,
          stored: put.status,
        };
      case "conflict":
        throw fail("daily_root_conflict");
      case "invalid":
        throw fail("storage_invalid");
      case "unavailable":
        throw fail("storage_unavailable");
    }
  }

  return { entriesThrough, build };
}

/**
 * The job definition. `candidates` (the dry run) counts the entries of the
 * log through the day and signs and stores nothing; `execute` stores the
 * checkpoint (format v2) and returns its tree size. The job asks to execute;
 * until it is on the schedule's EXECUTE_ALLOWED list the schedule runs it as
 * a dry run.
 */
export function dailyRootJob(deps: DailyCheckpointDeps): DailyRootJob {
  const service = createDailyCheckpointService(deps);
  const dayOfSlot = (slot: Date): string => {
    const day = dailyRootDay(slot);
    if (day === null)
      throw deps.fail ? deps.fail("day_invalid") : new DailyRootError("day_invalid");
    return day;
  };
  return Object.freeze({
    name: DAILY_ROOT_JOB,
    mode: "execute",
    everyMs: DAILY_ROOT_EVERY_MS,
    candidates: async (slot: Date, signal: AbortSignal) =>
      (await service.entriesThrough(dayOfSlot(slot), signal)).length,
    execute: async (slot: Date, signal: AbortSignal) => {
      const day = dayOfSlot(slot);
      const stored = await service.build(day, signal);
      // ADR §7 t. 7-9: sign, store, then stamp. Also on a second run of the
      // slot (`existing`), so a run that stopped after storing still stamps.
      if (deps.timeStamps)
        await stampDailyCheckpoint({
          institutionId: deps.institutionId,
          group: DAILY_ROOT_OBJECT_GROUP,
          day,
          note: stored.record.note,
          store: deps.store,
          timeStamps: deps.timeStamps,
          signal,
          fail: (code) => (deps.fail ? deps.fail(code) : new DailyRootError(code)),
        });
      // EVID-JAVNO-SIDRO: then witnesses and publication outside our infrastructure.
      if (deps.timeStamps && deps.anchor && !signal.aborted)
        await anchorDailyCheckpoint({
          institutionId: deps.institutionId,
          group: DAILY_ROOT_OBJECT_GROUP,
          day,
          note: stored.record.note,
          entriesThrough: () => service.entriesThrough(day, signal),
          store: deps.store,
          anchor: deps.anchor,
          signal,
          fail: (code) => (deps.fail ? deps.fail(code) : new DailyRootError(code)),
        });
      return stored.treeSize;
    },
  });
}

/** Registers the job on the worker's schedule. */
export function registerDailyRoot(register: RegisterJob, deps: DailyCheckpointDeps): void {
  register(dailyRootJob(deps));
}
