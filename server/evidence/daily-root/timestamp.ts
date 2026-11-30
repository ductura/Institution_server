// ISTR-2 step 3 (D-72, D-209; Ductus ADR 2026-11-02 §5 t. 5 and §7 t. 7-9):
// the RFC 3161 time stamps of the daily checkpoint. After the checkpoint is
// stored, its whole signed note (text, blank line and signature line, the
// exact UTF-8 bytes of `note`; O-6 (a)) is hashed with SHA-256 and the digest
// goes to every configured TSA through the time-stamper port. Only the digest
// leaves the worker.
//
// Each valid stamp is stored as its own object: the TimeStampResp exactly as
// received (`tsr`), the certificate path to the pinned root and the CRLs of
// that path from the moment of the stamp (O-5 (b)), all base64 in a JCS text.
// A TSA without a valid stamp is written into the gap record of the day with
// its reason code; a day without any valid stamp is an alarm. Neither fails
// the job (ADR §5 t. 5): the next day stamps again, also over the same note
// when the log did not grow (ADR §7 t. 9, O-2 (c)).
//
// The port's shape is written out here: evidence does not import
// external/tsa (docs/server-map.md §2). The composition root passes
// createDailyTimeStamper from server/external/tsa, whose result has this shape.
import { createHash } from "node:crypto";

import { canonicalizeJcs, decodeStrictUtf8 } from "../../domain/index.ts";
import type { EvidencePayloadStore } from "../../external/storage/index.ts";

import { dayStart, sha256Hex } from "./daily-root.ts";

export const DAILY_TIMESTAMP_FORMAT = "ductura.evidence-daily-timestamp.v1";
export const DAILY_TIMESTAMP_GAP_FORMAT = "ductura.evidence-daily-timestamp-gap.v1";
/** A stored stamp with its chain and CRLs; real ones are tens of kilobytes. */
export const MAX_DAILY_TIMESTAMP_RECORD_BYTES = 4 * 1024 * 1024;
/** Certificates or CRLs per stamp; a real path has three certificates and two CRLs. */
export const MAX_DAILY_TIMESTAMP_ITEMS = 8;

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
/** `signal` is the job's, so the schedule can end every TSA and CRL request of the slot. */
export type DailyTimeStamper = (
  digest: Uint8Array,
  signal: AbortSignal,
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

export type DailyTimeStampGap = {
  day: string;
  format: typeof DAILY_TIMESTAMP_GAP_FORMAT;
  noteSha256: string;
  /** One entry per TSA without a valid stamp, in configuration order. */
  missing: { tsaId: string; attempts: number; code: string }[];
};

export type DailyTimeStampResult = {
  /** TSA ids with a stored stamp (`stored` or already there from an earlier run). */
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

/** The object key of a day's gap record. */
export function dailyTimeStampGapObjectHash(day: string): string {
  return sha256Hex(`${DAILY_TIMESTAMP_GAP_FORMAT}\n${day}`);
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

/** An outcome the port should never give is a missing stamp, not a stored one. */
function wellFormed(outcome: unknown): outcome is DailyTimeStampOutcome {
  if (!isRecord(outcome)) return false;
  const { tsaId, attempts, ok } = outcome;
  if (typeof tsaId !== "string" || tsaId.length > 40 || !TSA_ID.test(tsaId)) return false;
  if (typeof attempts !== "number" || !Number.isInteger(attempts) || attempts < 0) return false;
  const isCode = (code: unknown) => typeof code === "string" && CODE.test(code);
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
  return typeof id === "string" && id.length <= 40 && TSA_ID.test(id) ? id : "unknown";
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("aborted");
}

export type StampDailyCheckpointInput = {
  readonly institutionId: string;
  readonly objectGroup: string;
  readonly day: string;
  /** The whole signed note of the stored checkpoint. */
  readonly note: string;
  readonly store: Pick<EvidencePayloadStore, "putImmutable">;
  readonly timeStamps: DailyTimeStampDeps;
  readonly fail: (code: DailyTimeStampStoreProblem) => Error;
  /** The job's signal; an aborted slot records no gap and raises no alarm. */
  readonly signal: AbortSignal;
};

/**
 * Stamps the stored checkpoint of `day` and stores each valid stamp, then the
 * gap record when a TSA gave none. A stamp key already holding another stamp
 * of that day (an earlier run of the same slot) counts as stamped: the record
 * of a day is never overwritten. Throws only when the store refuses or is
 * unavailable, so the schedule runs the slot again; a TSA's failure never throws.
 */
export async function stampDailyCheckpoint(
  input: StampDailyCheckpointInput,
): Promise<DailyTimeStampResult> {
  const digest = checkpointNoteDigest(input.note);
  const noteSha256 = Buffer.from(digest).toString("hex");
  let outcomes: readonly unknown[];
  try {
    const result: unknown = await input.timeStamps.stamper(digest, input.signal);
    outcomes = Array.isArray(result) ? result : [];
  } catch {
    outcomes = [];
  }

  const put = async (segmentHash: string, value: unknown): Promise<void> => {
    const result = await input.store.putImmutable({
      institutionId: input.institutionId,
      evidencePackageId: input.objectGroup,
      segmentHash,
      canonicalPayload: canonicalizeJcs(value),
    });
    if (result.status === "invalid") throw input.fail("storage_invalid");
    if (result.status === "unavailable") throw input.fail("storage_unavailable");
    // stored, existing, or conflict: this key already holds a record of the day.
  };

  const stamped: string[] = [];
  const missing: { tsaId: string; attempts: number; code: string }[] = [];
  const withoutCrl: { tsaId: string; code: string }[] = [];
  for (const outcome of outcomes) {
    if (!wellFormed(outcome)) {
      missing.push({ tsaId: idOf(outcome), attempts: 0, code: "STAMPER_OUTCOME_INVALID" });
      continue;
    }
    if (!outcome.ok) {
      missing.push({ tsaId: outcome.tsaId, attempts: outcome.attempts, code: outcome.code });
      continue;
    }
    const record: DailyTimeStampRecord = {
      day: input.day,
      format: DAILY_TIMESTAMP_FORMAT,
      noteSha256,
      tsaId: outcome.tsaId,
      tsr: base64(outcome.tsr),
      certificates: outcome.certificates.map(base64),
      crls: outcome.crls.map(base64),
      revocationProblem: outcome.revocationProblem,
    };
    await put(dailyTimeStampObjectHash(input.day, outcome.tsaId), record);
    stamped.push(outcome.tsaId);
    if (outcome.revocationProblem !== null)
      withoutCrl.push({ tsaId: outcome.tsaId, code: outcome.revocationProblem });
  }
  // An aborted slot: the valid stamps above are kept, but its failures are
  // the abort's, not the TSAs', so no gap and no alarm; the slot runs again.
  if (input.signal.aborted) throw abortReason(input.signal);
  if (outcomes.length === 0)
    missing.push({ tsaId: "unknown", attempts: 0, code: "STAMPER_FAILED" });

  if (missing.length > 0) {
    const gap: DailyTimeStampGap = {
      day: input.day,
      format: DAILY_TIMESTAMP_GAP_FORMAT,
      noteSha256,
      missing,
    };
    await put(dailyTimeStampGapObjectHash(input.day), gap);
  }

  const raise = (event: DailyTimeStampAlarm): void => {
    try {
      input.timeStamps.alarm(event);
    } catch {
      // An alarm sink that fails must not undo stored stamps or fail the day.
    }
  };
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
}
