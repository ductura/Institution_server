// ISTR-2 step 3 (D-72, D-209; Ductus ADR 2026-11-02 §5 t. 5 and §7 t. 7-9):
// the RFC 3161 time stamps of the daily checkpoint. After the checkpoint is
// stored, its whole signed note (text, blank line and signature line, the
// exact UTF-8 bytes of `note`; O-6 (a)) is hashed with SHA-256 and the digest
// goes to every configured TSA through the time-stamper port. Only the digest
// leaves the worker.
//
// Each valid stamp is stored as its own day-addressed object (ISTR-2-K3-POHRANA,
// putDayAddressed of external/storage): the TimeStampResp exactly as
// received (`tsr`), the certificate path to the pinned root and the CRLs of
// that path from the moment of the stamp (O-5 (b)), all base64 in a JCS text.
// A stamp of the day stored by an earlier run of the slot counts: it is read
// back (readDayAddressed) and that TSA is neither stamped again nor missing.
// The TSAs still without a stamp are written into the day's gap records with
// their reason codes; a day without any valid stamp is an alarm. Neither fails
// the job (ADR §5 t. 5): the next day stamps again, also over the same note
// when the log did not grow (ADR §7 t. 9, O-2 (c)).
//
// Gap records are immutable too, so they form a sequence per day (run 0, 1,
// ...): a run writes the next one only when the set of missing TSAs changed,
// and the last one is the day's state. A later run that stamps every TSA
// closes the gap with a record whose `missing` is empty.
//
// The port's shape is written out here: evidence does not import
// external/tsa (docs/server-map.md §2). The composition root passes
// createDailyTimeStamper from server/external/tsa, whose result has this shape.
import { createHash } from "node:crypto";

import { canonicalizeJcs, decodeStrictUtf8 } from "../../domain/index.ts";
import type { DayAddressedGroup, DayAddressedObjectStore } from "../../external/storage/index.ts";

import { dayStart, sha256Hex } from "./daily-root.ts";

export const DAILY_TIMESTAMP_FORMAT = "ductura.evidence-daily-timestamp.v1";
export const DAILY_TIMESTAMP_GAP_FORMAT = "ductura.evidence-daily-timestamp-gap.v1";
/** A stored stamp with its chain and CRLs; real ones are tens of kilobytes. */
export const MAX_DAILY_TIMESTAMP_RECORD_BYTES = 4 * 1024 * 1024;
/** Certificates or CRLs per stamp; a real path has three certificates and two CRLs. */
export const MAX_DAILY_TIMESTAMP_ITEMS = 8;
/** Gap records per day; a slot that runs more often than this keeps its alarm, not more records. */
export const MAX_DAILY_TIMESTAMP_GAP_RUNS = 32;
/** Configured TSAs, as TSA_MAX_ENTRIES of external/tsa. */
export const MAX_DAILY_TIMESTAMP_TSAS = 5;

/** The outcome of one TSA, as createDailyTimeStamper of external/tsa gives it. */
export type DailyTimeStampOutcome =
  | {
      readonly tsaId: string;
      readonly attempts: number;
      readonly ok: true;
      readonly tsr: Uint8Array;
      readonly certificates: readonly Uint8Array[];
      readonly crls: readonly Uint8Array[];
      readonly revocationProblem: string | null;
    }
  | {
      readonly tsaId: string;
      readonly attempts: number;
      readonly ok: false;
      readonly code: string;
    };

/** The time-stamper port: one outcome per configured TSA for a 32-byte digest. */
/**
 * `signal` is the job's, so the schedule can end every TSA and CRL request of
 * the slot. `tsaIds`, when given, are the only configured TSAs called (the
 * submission stamp's retry asks only those whose stamp is missing).
 */
export type DailyTimeStamper = (
  digest: Uint8Array,
  signal: AbortSignal,
  tsaIds?: readonly string[],
) => Promise<readonly DailyTimeStampOutcome[]>;

export type DailyTimeStampAlarm = {
  readonly day: string;
  /**
   * no_time_stamp: no TSA gave a valid stamp (the day's alarm, ADR §5 t. 5);
   * time_stamp_missing: at least one did, but not every TSA;
   * revocation_missing: a stored stamp lacks a CRL of its chain (O-5 (b)).
   */
  readonly kind: "no_time_stamp" | "time_stamp_missing" | "revocation_missing";
  /** TSA ids concerned, in configuration order. */
  readonly tsaIds: readonly string[];
  /** Their reason codes, in the same order. */
  readonly codes: readonly string[];
};

export type DailyTimeStampDeps = {
  readonly stamper: DailyTimeStamper;
  /**
   * The ids of the configured TSAs, in configuration order: the TSAs the
   * stamper calls (`PILOT_TSA_CONFIG.tsas.map((t) => t.id)`). A day is fully
   * stamped when each has a stored stamp; then no TSA is called again.
   */
  readonly tsaIds: readonly string[];
  /** Raises the alarm; the composition root sends it to the operators. Never throws into the job. */
  readonly alarm: (event: DailyTimeStampAlarm) => void;
};

export type DailyTimeStampRecord = {
  day: string;
  format: typeof DAILY_TIMESTAMP_FORMAT;
  /** SHA-256 of the UTF-8 bytes of the whole signed note, lower-case hex: the stamped digest. */
  noteSha256: string;
  tsaId: string;
  /** Base64 of the TimeStampResp exactly as received. */
  tsr: string;
  /** Base64 DER, the signer first and the pinned root last. */
  certificates: string[];
  /** Base64 DER of each CRL of the path, exactly as received. */
  crls: string[];
  /** Null when the path has all its CRLs; otherwise the reason code. */
  revocationProblem: string | null;
};

export type DailyTimeStampGapEntry = { tsaId: string; attempts: number; code: string };

export type DailyTimeStampGap = {
  day: string;
  format: typeof DAILY_TIMESTAMP_GAP_FORMAT;
  noteSha256: string;
  /** Its place in the day's sequence, from 0; the last record is the day's state. */
  run: number;
  /**
   * One entry per TSA without a valid stamp of the day after this run, in
   * configuration order, then any outcome the port should not have given.
   * Empty: a later run closed the gap of an earlier one.
   */
  missing: DailyTimeStampGapEntry[];
};

export type DailyTimeStampResult = {
  /** TSA ids with a stored stamp of the day, from this run or an earlier one. */
  readonly stamped: readonly string[];
  /** TSA ids without a valid stamp, written into the gap record. */
  readonly missing: readonly string[];
};

export type DailyTimeStampStoreProblem = "storage_invalid" | "storage_unavailable";

const TSA_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const CODE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/u;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;
const HEX64 = /^[0-9a-f]{64}$/u;

/** The digest every TSA stamps: SHA-256 of the exact UTF-8 bytes of the signed note (O-6 (a)). */
export function checkpointNoteDigest(note: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(createHash("sha256").update(note, "utf8").digest());
}

/** The object key of a day's stamp from one TSA. */
export function dailyTimeStampObjectHash(day: string, tsaId: string): string {
  return sha256Hex(`${DAILY_TIMESTAMP_FORMAT}\n${day}\n${tsaId}`);
}

/** The object key of the gap record `run` of a day. */
export function dailyTimeStampGapObjectHash(day: string, run: number): string {
  return sha256Hex(`${DAILY_TIMESTAMP_GAP_FORMAT}\n${day}\n${run}`);
}

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");

/** Exact bytes from canonical base64, or null. */
function fromBase64(text: unknown): Uint8Array | null {
  if (typeof text !== "string" || text.length === 0 || !BASE64.test(text)) return null;
  return new Uint8Array(Buffer.from(text, "base64"));
}

export function encodeDailyTimeStamp(record: DailyTimeStampRecord): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(canonicalizeJcs(record), "utf8"));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function base64List(value: unknown, min: number): string[] | null {
  if (!Array.isArray(value) || value.length < min || value.length > MAX_DAILY_TIMESTAMP_ITEMS)
    return null;
  return value.every((item) => fromBase64(item) !== null) ? (value as string[]) : null;
}

/**
 * Reads a stored stamp record: only the exact JCS text of a well-formed
 * record, so the bytes ISTR-2 step 4 verifies are the bytes that were stored.
 */
export function decodeDailyTimeStamp(bytes: Uint8Array): DailyTimeStampRecord | null {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_DAILY_TIMESTAMP_RECORD_BYTES) return null;
  const text = decodeStrictUtf8(bytes);
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  const keys = [
    "certificates",
    "crls",
    "day",
    "format",
    "noteSha256",
    "revocationProblem",
    "tsaId",
    "tsr",
  ];
  if (Object.keys(value).sort().join() !== keys.join()) return null;
  const { day, format, noteSha256, tsaId, tsr, revocationProblem } = value;
  const certificates = base64List(value["certificates"], 2);
  const crls = base64List(value["crls"], 0);
  if (format !== DAILY_TIMESTAMP_FORMAT || dayStart(day) === null) return null;
  if (typeof noteSha256 !== "string" || !HEX64.test(noteSha256)) return null;
  if (typeof tsaId !== "string" || tsaId.length > 40 || !TSA_ID.test(tsaId)) return null;
  if (fromBase64(tsr) === null || certificates === null || crls === null) return null;
  if (
    revocationProblem !== null &&
    (typeof revocationProblem !== "string" || !CODE.test(revocationProblem))
  )
    return null;
  const record: DailyTimeStampRecord = {
    day: day as string,
    format,
    noteSha256,
    tsaId,
    tsr: tsr as string,
    certificates,
    crls,
    revocationProblem,
  };
  return Buffer.from(encodeDailyTimeStamp(record)).equals(Buffer.from(bytes)) ? record : null;
}

export function encodeDailyTimeStampGap(gap: DailyTimeStampGap): Uint8Array<ArrayBuffer> {
  return new Uint8Array(Buffer.from(canonicalizeJcs(gap), "utf8"));
}

const isCode = (code: unknown): code is string => typeof code === "string" && CODE.test(code);
const isTsaId = (id: unknown): id is string =>
  typeof id === "string" && id.length <= 40 && TSA_ID.test(id);

/** Reads a stored gap record: only the exact JCS text of a well-formed record. */
export function decodeDailyTimeStampGap(bytes: Uint8Array): DailyTimeStampGap | null {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_DAILY_TIMESTAMP_RECORD_BYTES) return null;
  const text = decodeStrictUtf8(bytes);
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  if (Object.keys(value).sort().join() !== "day,format,missing,noteSha256,run") return null;
  const { day, format, noteSha256, run, missing } = value;
  if (format !== DAILY_TIMESTAMP_GAP_FORMAT || dayStart(day) === null) return null;
  if (typeof noteSha256 !== "string" || !HEX64.test(noteSha256)) return null;
  if (typeof run !== "number" || !Number.isInteger(run) || run < 0) return null;
  if (run >= MAX_DAILY_TIMESTAMP_GAP_RUNS) return null;
  if (!Array.isArray(missing) || missing.length > 2 * MAX_DAILY_TIMESTAMP_ITEMS) return null;
  const entries: DailyTimeStampGapEntry[] = [];
  for (const entry of missing) {
    if (!isRecord(entry) || Object.keys(entry).sort().join() !== "attempts,code,tsaId") return null;
    const { tsaId, attempts, code } = entry;
    if (!isTsaId(tsaId)) return null;
    if (typeof attempts !== "number" || !Number.isInteger(attempts) || attempts < 0) return null;
    if (!isCode(code)) return null;
    entries.push({ tsaId, attempts, code });
  }
  const gap: DailyTimeStampGap = {
    day: day as string,
    format,
    noteSha256,
    run,
    missing: entries,
  };
  return Buffer.from(encodeDailyTimeStampGap(gap)).equals(Buffer.from(bytes)) ? gap : null;
}

/** An outcome the port should never give is a missing stamp, not a stored one. */
function wellFormed(outcome: unknown): outcome is DailyTimeStampOutcome {
  if (!isRecord(outcome)) return false;
  const { tsaId, attempts, ok } = outcome;
  if (!isTsaId(tsaId)) return false;
  if (typeof attempts !== "number" || !Number.isInteger(attempts) || attempts < 0) return false;
  if (ok === false) return isCode(outcome["code"]);
  if (ok !== true) return false;
  const isBytes = (b: unknown) => b instanceof Uint8Array && b.byteLength > 0;
  const isList = (l: unknown, min: number) =>
    Array.isArray(l) &&
    l.length >= min &&
    l.length <= MAX_DAILY_TIMESTAMP_ITEMS &&
    l.every(isBytes);
  const problem = outcome["revocationProblem"];
  return (
    isBytes(outcome["tsr"]) &&
    isList(outcome["certificates"], 2) &&
    isList(outcome["crls"], 0) &&
    (problem === null || isCode(problem))
  );
}

/** The TSA id of a malformed outcome when it has a usable one. */
function idOf(outcome: unknown): string {
  const id = isRecord(outcome) ? outcome["tsaId"] : undefined;
  return isTsaId(id) ? id : "unknown";
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("aborted");
}

export type StampDailyCheckpointInput = {
  readonly institutionId: string;
  readonly group: DayAddressedGroup;
  readonly day: string;
  /** The whole signed note of the stored checkpoint. */
  readonly note: string;
  readonly store: Pick<DayAddressedObjectStore, "putDayAddressed" | "readDayAddressed">;
  readonly timeStamps: DailyTimeStampDeps;
  readonly fail: (code: DailyTimeStampStoreProblem) => Error;
  /** The job's signal; an aborted slot records no gap and raises no alarm. */
  readonly signal: AbortSignal;
};

/** Configured ids as given, or null when the list is empty, too long, malformed or repeats one. */
function configuredIds(ids: unknown): readonly string[] | null {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_DAILY_TIMESTAMP_TSAS) return null;
  if (!ids.every(isTsaId) || new Set(ids).size !== ids.length) return null;
  return ids as string[];
}

const sameTsaIds = (a: readonly DailyTimeStampGapEntry[], b: readonly DailyTimeStampGapEntry[]) =>
  a.map((m) => m.tsaId).join() === b.map((m) => m.tsaId).join();

/**
 * Stamps the stored checkpoint of `day` and stores each valid stamp, then
 * brings the day's gap records up to date. A TSA whose stamp of the day an
 * earlier run stored is neither stamped again nor missing; when every
 * configured TSA has one, no TSA is called. A stamp key holding anything but
 * a stamp of this note and TSA, a store that refuses or is unavailable throws,
 * so the schedule runs the slot again; a TSA's failure never throws.
 */
export async function stampDailyCheckpoint(
  input: StampDailyCheckpointInput,
): Promise<DailyTimeStampResult> {
  const digest = checkpointNoteDigest(input.note);
  const noteSha256 = Buffer.from(digest).toString("hex");
  const at = (dayKey: string) => ({
    institutionId: input.institutionId,
    group: input.group,
    dayKey,
  });
  const read = async (dayKey: string): Promise<Uint8Array | null> => {
    const result = await input.store.readDayAddressed(at(dayKey));
    if (result.status === "found") return result.bytes;
    if (result.status === "not_found") return null;
    throw input.fail("storage_unavailable");
  };
  /** Stores a record; false when the key already holds other bytes. */
  const put = async (dayKey: string, value: unknown): Promise<boolean> => {
    const result = await input.store.putDayAddressed({
      ...at(dayKey),
      canonicalPayload: canonicalizeJcs(value),
    });
    if (result.status === "invalid") throw input.fail("storage_invalid");
    if (result.status === "unavailable") throw input.fail("storage_unavailable");
    return result.status !== "conflict";
  };
  /** Whether the day's stamp of `tsaId` is stored; anything else under its key throws. */
  const hasStamp = async (tsaId: string): Promise<boolean> => {
    const bytes = await read(dailyTimeStampObjectHash(input.day, tsaId));
    if (bytes === null) return false;
    const record = decodeDailyTimeStamp(bytes);
    if (
      record === null ||
      record.day !== input.day ||
      record.tsaId !== tsaId ||
      record.noteSha256 !== noteSha256
    )
      throw input.fail("storage_invalid");
    return true;
  };
  const raise = (event: DailyTimeStampAlarm): void => {
    try {
      input.timeStamps.alarm(event);
    } catch {
      // An alarm sink that fails must not undo stored stamps or fail the day.
    }
  };

  const tsaIds = configuredIds(input.timeStamps.tsaIds);
  const earlier = new Set<string>();
  for (const tsaId of tsaIds ?? []) if (await hasStamp(tsaId)) earlier.add(tsaId);

  let outcomes: readonly unknown[] = [];
  if (tsaIds !== null && earlier.size < tsaIds.length) {
    try {
      const result: unknown = await input.timeStamps.stamper(digest, input.signal);
      outcomes = Array.isArray(result) ? result : [];
    } catch {
      outcomes = [];
    }
  }

  const stampedNow = new Set<string>();
  const failure = new Map<string, DailyTimeStampGapEntry>();
  const unexpected: DailyTimeStampGapEntry[] = [];
  const withoutCrl: { tsaId: string; code: string }[] = [];
  const seen = new Set<string>();
  for (const outcome of outcomes) {
    const id = idOf(outcome);
    // An outcome for a TSA that is not configured, or a second one for a TSA,
    // is the port's fault: never stored, recorded with the gap.
    if (tsaIds === null || !tsaIds.includes(id) || seen.has(id)) {
      unexpected.push({ tsaId: id, attempts: 0, code: "STAMPER_OUTCOME_INVALID" });
      continue;
    }
    seen.add(id);
    if (!wellFormed(outcome)) {
      failure.set(id, { tsaId: id, attempts: 0, code: "STAMPER_OUTCOME_INVALID" });
      continue;
    }
    if (earlier.has(id)) continue;
    if (!outcome.ok) {
      failure.set(id, { tsaId: id, attempts: outcome.attempts, code: outcome.code });
      continue;
    }
    const record: DailyTimeStampRecord = {
      day: input.day,
      format: DAILY_TIMESTAMP_FORMAT,
      noteSha256,
      tsaId: id,
      tsr: base64(outcome.tsr),
      certificates: outcome.certificates.map(base64),
      crls: outcome.crls.map(base64),
      revocationProblem: outcome.revocationProblem,
    };
    if (await put(dailyTimeStampObjectHash(input.day, id), record)) {
      stampedNow.add(id);
      if (outcome.revocationProblem !== null)
        withoutCrl.push({ tsaId: id, code: outcome.revocationProblem });
    } else if (await hasStamp(id)) {
      // Another run of the slot stored its stamp first: that one is the day's.
      earlier.add(id);
    }
  }
  // An aborted slot: the valid stamps above are kept, but its failures are
  // the abort's, not the TSAs', so no gap and no alarm; the slot runs again.
  if (input.signal.aborted) throw abortReason(input.signal);

  const stamped = (tsaIds ?? []).filter((id) => earlier.has(id) || stampedNow.has(id));
  const missing: DailyTimeStampGapEntry[] =
    tsaIds === null
      ? [{ tsaId: "unknown", attempts: 0, code: "TSA_CONFIG_INVALID" }]
      : tsaIds
          .filter((id) => !stamped.includes(id))
          .map(
            (id) =>
              failure.get(id) ?? {
                tsaId: id,
                attempts: 0,
                code: seen.size === 0 ? "STAMPER_FAILED" : "STAMPER_OUTCOME_MISSING",
              },
          );
  missing.push(...unexpected);

  await recordGap(missing);

  if (missing.length > 0)
    raise({
      day: input.day,
      kind: stamped.length === 0 ? "no_time_stamp" : "time_stamp_missing",
      tsaIds: missing.map((m) => m.tsaId),
      codes: missing.map((m) => m.code),
    });
  if (withoutCrl.length > 0)
    raise({
      day: input.day,
      kind: "revocation_missing",
      tsaIds: withoutCrl.map((m) => m.tsaId),
      codes: withoutCrl.map((m) => m.code),
    });
  return { stamped, missing: missing.map((m) => m.tsaId) };

  /**
   * Appends a gap record when the set of missing TSAs differs from the last
   * one of the day; nothing when it is the same, or when the day never had a
   * gap and has none now.
   */
  async function recordGap(now: DailyTimeStampGapEntry[]): Promise<void> {
    let latest: DailyTimeStampGap | null = null;
    let run = 0;
    for (; run < MAX_DAILY_TIMESTAMP_GAP_RUNS; run++) {
      const bytes = await read(dailyTimeStampGapObjectHash(input.day, run));
      if (bytes === null) break;
      latest = ownGap(bytes, run);
    }
    if (latest === null ? now.length === 0 : sameTsaIds(latest.missing, now)) return;
    // The sequence is full: the alarm still goes out, no further record.
    if (run === MAX_DAILY_TIMESTAMP_GAP_RUNS) return;
    const gap: DailyTimeStampGap = {
      day: input.day,
      format: DAILY_TIMESTAMP_GAP_FORMAT,
      noteSha256,
      run,
      missing: now,
    };
    const key = dailyTimeStampGapObjectHash(input.day, run);
    // Another run of the slot wrote this place first: its record stands.
    if (!(await put(key, gap))) ownGap((await read(key)) ?? new Uint8Array(), run);
  }

  /** The gap record `run` of this day and note; anything else under its key throws. */
  function ownGap(bytes: Uint8Array, run: number): DailyTimeStampGap {
    const gap = decodeDailyTimeStampGap(bytes);
    if (gap === null || gap.day !== input.day || gap.run !== run || gap.noteSha256 !== noteSha256)
      throw input.fail("storage_invalid");
    return gap;
  }
}
