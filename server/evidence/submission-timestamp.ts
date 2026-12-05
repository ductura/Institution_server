// EVID-ZIG-PREDAJE (owner, 4. 12. 2026): an RFC 3161 time stamp of every
// submission receipt. Once the receipt v2 is signed and bound, the SHA-256 of
// its canonical payload (`payloadDigestSha256`, the bytes the signature covers)
// goes to every configured TSA through the same time-stamper port as the daily
// checkpoint (DailyTimeStamper; the composition root passes
// createDailyTimeStamper of server/external/tsa). Only that digest leaves the
// process: no id, text or name.
//
// Each valid stamp is stored as its own immutable object of the institution
// (`evidence-submission-timestamp`, a key derived from format, submission and
// TSA): the TimeStampResp exactly as received, the certificate path and the
// CRLs of that path, all base64 in a JCS text, as the daily stamps are. A TSA
// whose stamp of the submission an earlier run stored is not called again:
// the stamper is asked for the missing TSAs only. A record the store would
// refuse for its size (MAX_EVIDENCE_SEGMENT_BYTES, base64 included) keeps the
// stamp and the path without the CRLs, marked TSA_REVOCATION_TOO_LARGE.
//
// A TSA without a stamp is a gap record, never a failed submission: the
// submission has already been answered when this runs, and nothing here
// throws. Gap records are immutable too and form a sequence per submission
// (run 0, 1, ...); a run appends one only when the set of missing TSAs
// changed, so a later run that stamps every TSA closes the gap with a record
// whose `missing` is empty. With stamping off in the process every TSA is
// missing with the reason the composition root gives (TSA_DISABLED).
//
// The stamp says that these receipt bytes existed at `genTime` at the latest;
// nothing about content, authorship or completeness (BACKEND.md §4.2).
import { createHash } from "node:crypto";

import { canonicalizeJcs, decodeStrictUtf8, MAX_EVIDENCE_SEGMENT_BYTES } from "../domain/index.ts";
import type { DayAddressedObjectStore } from "../external/storage/index.ts";

import type { DailyTimeStampOutcome, DailyTimeStamper } from "./daily-root/index.ts";

export const SUBMISSION_TIMESTAMP_GROUP = "evidence-submission-timestamp" as const;
export const SUBMISSION_TIMESTAMP_FORMAT = "ductura.evidence-submission-timestamp.v1";
export const SUBMISSION_TIMESTAMP_GAP_FORMAT = "ductura.evidence-submission-timestamp-gap.v1";
/** A stored stamp with its chain and CRLs; real ones are tens of kilobytes. */
export const MAX_SUBMISSION_TIMESTAMP_RECORD_BYTES = 4 * 1024 * 1024;
/** Gap records per submission; beyond this the alarm still goes out, no further record. */
export const MAX_SUBMISSION_TIMESTAMP_GAP_RUNS = 16;
/** Certificates or CRLs per stamp, as the daily stamps. */
const MAX_ITEMS = 8;
/** Configured TSAs, as TSA_MAX_ENTRIES of external/tsa. */
const MAX_TSAS = 5;

export type SubmissionTimeStampOff = { readonly off: string };

export type SubmissionTimeStamps = {
  /** The port, or the reason this process does not stamp (every TSA is then missing with it). */
  readonly stamper: DailyTimeStamper | SubmissionTimeStampOff;
  /** The configured TSA ids in configuration order, the TSAs the stamper calls. */
  readonly tsaIds: readonly string[];
  /** Codes only, never an id; the composition root logs it. Never throws into the run. */
  readonly alarm: (event: SubmissionTimeStampAlarm) => void;
};

export type SubmissionTimeStampAlarm = {
  /**
   * no_time_stamp: no TSA has a stamp of the submission; time_stamp_missing:
   * some, not all; revocation_missing: a stored stamp lacks a CRL of its
   * chain; not_recorded: the run could not read or write the store, or its
   * input was not usable, so not even a gap is recorded.
   */
  readonly kind: "no_time_stamp" | "time_stamp_missing" | "revocation_missing" | "not_recorded";
  readonly tsaIds: readonly string[];
  readonly codes: readonly string[];
};

export type SubmissionTimeStampRecord = {
  format: typeof SUBMISSION_TIMESTAMP_FORMAT;
  submissionId: string;
  /** The receipt's payloadDigestSha256: the stamped digest, lower-case hex. */
  receiptSha256: string;
  tsaId: string;
  /** Base64 of the TimeStampResp exactly as received. */
  tsr: string;
  /** Base64 DER, the signer first and the pinned root last. */
  certificates: string[];
  /** Base64 DER of each CRL of the path, exactly as received. */
  crls: string[];
  revocationProblem: string | null;
};

export type SubmissionTimeStampGapEntry = { tsaId: string; attempts: number; code: string };

export type SubmissionTimeStampGap = {
  format: typeof SUBMISSION_TIMESTAMP_GAP_FORMAT;
  submissionId: string;
  receiptSha256: string;
  run: number;
  /** One entry per TSA without a stamp after this run; empty closes an earlier gap. */
  missing: SubmissionTimeStampGapEntry[];
};

export type SubmissionTimeStampResult =
  | {
      readonly status: "recorded";
      readonly stamped: readonly string[];
      readonly missing: readonly string[];
    }
  | { readonly status: "not_recorded"; readonly code: SubmissionTimeStampProblem };

export type SubmissionTimeStampProblem =
  "input_invalid" | "storage_invalid" | "storage_unavailable";

export type StampSubmissionInput = {
  readonly institutionId: string;
  readonly submissionId: string;
  readonly receiptSha256: string;
  readonly store: Pick<DayAddressedObjectStore, "putDayAddressed" | "readDayAddressed">;
  readonly timeStamps: SubmissionTimeStamps;
  /** Ends the TSA and CRL requests of the run (shutdown); the records are written after it either way. */
  readonly signal: AbortSignal;
  /**
   * The TSA and CRL requests' budget, counted from the call to the TSAs (after
   * the storage reads), on top of `signal`. Absent: `signal` alone.
   */
  readonly budgetMs?: number;
};

const TSA_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const CODE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/u;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;
const HEX64 = /^[0-9a-f]{64}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** The CRLs of a stamp did not fit the store with it; the stamp is kept without them. */
export const REVOCATION_TOO_LARGE = "TSA_REVOCATION_TOO_LARGE";
/** Not even the stamp and its certificate path fit the store: a gap, not a record. */
export const STAMP_TOO_LARGE = "TSA_STAMP_TOO_LARGE";

/** Whether the store takes the record: its limit is on the UTF-8 bytes of the JCS text. */
const fits = (record: SubmissionTimeStampRecord): boolean =>
  Buffer.byteLength(canonicalizeJcs(record), "utf8") <= MAX_EVIDENCE_SEGMENT_BYTES;

const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
const isTsaId = (id: unknown): id is string =>
  typeof id === "string" && id.length <= 40 && TSA_ID.test(id);
const isCode = (code: unknown): code is string => typeof code === "string" && CODE.test(code);
const isCount = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const isBase64 = (text: unknown): text is string =>
  typeof text === "string" && text.length > 0 && BASE64.test(text);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The object key of the stamp of one submission from one TSA. */
export function submissionTimeStampObjectHash(submissionId: string, tsaId: string): string {
  return sha256Hex(`${SUBMISSION_TIMESTAMP_FORMAT}\n${submissionId}\n${tsaId}`);
}

/** The object key of the gap record `run` of one submission. */
export function submissionTimeStampGapObjectHash(submissionId: string, run: number): string {
  return sha256Hex(`${SUBMISSION_TIMESTAMP_GAP_FORMAT}\n${submissionId}\n${run}`);
}

/** The JSON value of exact JCS bytes with exactly `keys`, or null. */
function exactJcs(bytes: Uint8Array, keys: string): Record<string, unknown> | null {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_SUBMISSION_TIMESTAMP_RECORD_BYTES)
    return null;
  const text = decodeStrictUtf8(bytes);
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value) || Object.keys(value).sort().join() !== keys) return null;
  return canonicalizeJcs(value) === text ? value : null;
}

const base64List = (value: unknown, min: number): value is string[] =>
  Array.isArray(value) && value.length >= min && value.length <= MAX_ITEMS && value.every(isBase64);

/** A stored stamp: only the exact JCS text of a well-formed record. */
export function decodeSubmissionTimeStamp(bytes: Uint8Array): SubmissionTimeStampRecord | null {
  const v = exactJcs(
    bytes,
    "certificates,crls,format,receiptSha256,revocationProblem,submissionId,tsaId,tsr",
  );
  if (v === null || v["format"] !== SUBMISSION_TIMESTAMP_FORMAT) return null;
  const { submissionId, receiptSha256, tsaId, tsr, certificates, crls, revocationProblem } = v;
  if (typeof submissionId !== "string" || !UUID.test(submissionId)) return null;
  if (typeof receiptSha256 !== "string" || !HEX64.test(receiptSha256)) return null;
  if (!isTsaId(tsaId) || !isBase64(tsr)) return null;
  if (!base64List(certificates, 2) || !base64List(crls, 0)) return null;
  if (revocationProblem !== null && !isCode(revocationProblem)) return null;
  return v as SubmissionTimeStampRecord;
}

/** A stored gap record: only the exact JCS text of a well-formed record. */
export function decodeSubmissionTimeStampGap(bytes: Uint8Array): SubmissionTimeStampGap | null {
  const v = exactJcs(bytes, "format,missing,receiptSha256,run,submissionId");
  if (v === null || v["format"] !== SUBMISSION_TIMESTAMP_GAP_FORMAT) return null;
  const { submissionId, receiptSha256, run, missing } = v;
  if (typeof submissionId !== "string" || !UUID.test(submissionId)) return null;
  if (typeof receiptSha256 !== "string" || !HEX64.test(receiptSha256)) return null;
  if (!isCount(run) || run >= MAX_SUBMISSION_TIMESTAMP_GAP_RUNS) return null;
  if (!Array.isArray(missing) || missing.length > 2 * MAX_ITEMS) return null;
  const wellFormed = missing.every(
    (m) =>
      isRecord(m) &&
      Object.keys(m).sort().join() === "attempts,code,tsaId" &&
      isTsaId(m["tsaId"]) &&
      isCount(m["attempts"]) &&
      isCode(m["code"]),
  );
  return wellFormed ? (v as SubmissionTimeStampGap) : null;
}

/** An outcome the port should never give is a missing stamp, not a stored one. */
function wellFormed(outcome: unknown): outcome is DailyTimeStampOutcome {
  if (!isRecord(outcome) || !isTsaId(outcome["tsaId"]) || !isCount(outcome["attempts"]))
    return false;
  if (outcome["ok"] === false) return isCode(outcome["code"]);
  if (outcome["ok"] !== true) return false;
  const isBytes = (b: unknown) => b instanceof Uint8Array && b.byteLength > 0;
  const isList = (l: unknown, min: number) =>
    Array.isArray(l) && l.length >= min && l.length <= MAX_ITEMS && l.every(isBytes);
  const problem = outcome["revocationProblem"];
  return (
    isBytes(outcome["tsr"]) &&
    isList(outcome["certificates"], 2) &&
    isList(outcome["crls"], 0) &&
    (problem === null || isCode(problem))
  );
}

class StoreProblem extends Error {
  readonly code: SubmissionTimeStampProblem;
  constructor(code: SubmissionTimeStampProblem) {
    super(code);
    this.code = code;
  }
}

function configuredIds(ids: unknown): readonly string[] | null {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_TSAS) return null;
  return ids.every(isTsaId) && new Set(ids).size === ids.length ? (ids as string[]) : null;
}

/**
 * Stamps one submission's receipt digest with every configured TSA that has
 * no stored stamp of it yet, stores each valid stamp and brings the
 * submission's gap records up to date. Never throws and never rejects: a
 * store it cannot use is `not_recorded` with an alarm.
 */
export async function stampSubmissionReceipt(
  input: StampSubmissionInput,
): Promise<SubmissionTimeStampResult> {
  const raise = (event: SubmissionTimeStampAlarm): void => {
    try {
      input.timeStamps.alarm(event);
    } catch {
      // An alarm sink that fails must not undo stored stamps.
    }
  };
  const tsaIds = configuredIds(input.timeStamps.tsaIds);
  if (
    typeof input.submissionId !== "string" ||
    !UUID.test(input.submissionId) ||
    typeof input.receiptSha256 !== "string" ||
    !HEX64.test(input.receiptSha256) ||
    tsaIds === null
  ) {
    raise({ kind: "not_recorded", tsaIds: [], codes: ["input_invalid"] });
    return { status: "not_recorded", code: "input_invalid" };
  }
  try {
    return await run(input, tsaIds, raise);
  } catch (error) {
    const code = error instanceof StoreProblem ? error.code : "storage_unavailable";
    raise({ kind: "not_recorded", tsaIds: [], codes: [code] });
    return { status: "not_recorded", code };
  }
}

async function run(
  input: StampSubmissionInput,
  tsaIds: readonly string[],
  raise: (event: SubmissionTimeStampAlarm) => void,
): Promise<SubmissionTimeStampResult> {
  const { submissionId, receiptSha256 } = input;
  const at = (dayKey: string) => ({
    institutionId: input.institutionId,
    group: SUBMISSION_TIMESTAMP_GROUP,
    dayKey,
  });
  const read = async (key: string): Promise<Uint8Array | null> => {
    const result = await input.store.readDayAddressed(at(key));
    if (result.status === "found") return result.bytes;
    if (result.status === "not_found") return null;
    throw new StoreProblem("storage_unavailable");
  };
  /** False when the key already holds other bytes. */
  const put = async (key: string, value: unknown): Promise<boolean> => {
    const result = await input.store.putDayAddressed({
      ...at(key),
      canonicalPayload: canonicalizeJcs(value),
    });
    if (result.status === "invalid") throw new StoreProblem("storage_invalid");
    if (result.status === "unavailable") throw new StoreProblem("storage_unavailable");
    return result.status !== "conflict";
  };
  const hasStamp = async (tsaId: string): Promise<boolean> => {
    const bytes = await read(submissionTimeStampObjectHash(submissionId, tsaId));
    if (bytes === null) return false;
    const record = decodeSubmissionTimeStamp(bytes);
    if (
      record?.submissionId !== submissionId ||
      record.tsaId !== tsaId ||
      record.receiptSha256 !== receiptSha256
    )
      throw new StoreProblem("storage_invalid");
    return true;
  };

  /**
   * The record of one stamp within the store's size limit: whole, or without
   * the CRLs (a stamp kept outweighs revocation data; the alarm says it), or
   * null when even the stamp and its path do not fit.
   */
  const recordOf = (
    id: string,
    outcome: Extract<DailyTimeStampOutcome, { ok: true }>,
  ): SubmissionTimeStampRecord | null => {
    const whole: SubmissionTimeStampRecord = {
      format: SUBMISSION_TIMESTAMP_FORMAT,
      submissionId,
      receiptSha256,
      tsaId: id,
      tsr: base64(outcome.tsr),
      certificates: outcome.certificates.map(base64),
      crls: outcome.crls.map(base64),
      revocationProblem: outcome.revocationProblem,
    };
    if (fits(whole)) return whole;
    const withoutCrls = { ...whole, crls: [], revocationProblem: REVOCATION_TOO_LARGE };
    return fits(withoutCrls) ? withoutCrls : null;
  };

  const earlier = new Set<string>();
  for (const tsaId of tsaIds) if (await hasStamp(tsaId)) earlier.add(tsaId);

  const stamper = input.timeStamps.stamper;
  const off = typeof stamper === "function" ? null : offCode(stamper);
  let outcomes: readonly unknown[] = [];
  if (typeof stamper === "function" && earlier.size < tsaIds.length) {
    try {
      const signal =
        input.budgetMs === undefined
          ? input.signal
          : AbortSignal.any([input.signal, AbortSignal.timeout(input.budgetMs)]);
      const missingIds = tsaIds.filter((id) => !earlier.has(id));
      const result: unknown = await stamper(Buffer.from(receiptSha256, "hex"), signal, missingIds);
      outcomes = Array.isArray(result) ? result : [];
    } catch {
      outcomes = [];
    }
  }

  const stampedNow = new Set<string>();
  const failure = new Map<string, SubmissionTimeStampGapEntry>();
  const unexpected: SubmissionTimeStampGapEntry[] = [];
  const withoutCrl: { tsaId: string; code: string }[] = [];
  const seen = new Set<string>();
  for (const outcome of outcomes) {
    const id = isRecord(outcome) && isTsaId(outcome["tsaId"]) ? outcome["tsaId"] : "unknown";
    if (!tsaIds.includes(id) || seen.has(id)) {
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
    const record = recordOf(id, outcome);
    if (record === null) {
      failure.set(id, { tsaId: id, attempts: outcome.attempts, code: STAMP_TOO_LARGE });
      continue;
    }
    if (await put(submissionTimeStampObjectHash(submissionId, id), record)) {
      stampedNow.add(id);
      if (record.revocationProblem !== null)
        withoutCrl.push({ tsaId: id, code: record.revocationProblem });
    } else if (await hasStamp(id)) {
      // Another run (a second tab, a repeated request) stored its stamp first.
      earlier.add(id);
    }
  }

  const isStamped = (id: string) => earlier.has(id) || stampedNow.has(id);
  /**
   * What is missing by the store, not by this run alone: another process may
   * have stored a stamp of the same submission meanwhile (two servers, two
   * requests), so every TSA without a stamp here is read again.
   */
  const missingNow = async (): Promise<SubmissionTimeStampGapEntry[]> => {
    for (const id of tsaIds) if (!isStamped(id) && (await hasStamp(id))) earlier.add(id);
    const list = tsaIds
      .filter((id) => !isStamped(id))
      .map(
        (id) =>
          failure.get(id) ?? {
            tsaId: id,
            attempts: 0,
            code: off ?? (seen.size === 0 ? "STAMPER_FAILED" : "STAMPER_OUTCOME_MISSING"),
          },
      );
    return [...list, ...unexpected];
  };

  // Until the last gap record agrees with the stamps the store holds: after a
  // record this run appended, or one another run appended first, the stamps
  // are read again, since a concurrent run may have stored one in between.
  // Every round but the last grows the sequence, so it ends at the limit.
  let missing = await missingNow();
  while ((await recordGap(missing)) === "appended") missing = await missingNow();
  const stamped = tsaIds.filter(isStamped);

  if (missing.length > 0)
    raise({
      kind: stamped.length === 0 ? "no_time_stamp" : "time_stamp_missing",
      tsaIds: missing.map((m) => m.tsaId),
      codes: missing.map((m) => m.code),
    });
  if (withoutCrl.length > 0)
    raise({
      kind: "revocation_missing",
      tsaIds: withoutCrl.map((m) => m.tsaId),
      codes: withoutCrl.map((m) => m.code),
    });
  return { status: "recorded", stamped, missing: missing.map((m) => m.tsaId) };

  /**
   * Appends a gap record when the set of missing TSAs differs from the last
   * one: "appended" when this run or a concurrent one appended a record,
   * "settled" when the last record already says the same or no place is left.
   */
  async function recordGap(now: SubmissionTimeStampGapEntry[]): Promise<"appended" | "settled"> {
    let latest: SubmissionTimeStampGap | null = null;
    let next = 0;
    for (; next < MAX_SUBMISSION_TIMESTAMP_GAP_RUNS; next++) {
      const bytes = await read(submissionTimeStampGapObjectHash(submissionId, next));
      if (bytes === null) break;
      latest = ownGap(bytes, next);
    }
    const same =
      latest !== null &&
      latest.missing.map((m) => m.tsaId).join() === now.map((m) => m.tsaId).join();
    if (latest === null ? now.length === 0 : same) return "settled";
    if (next === MAX_SUBMISSION_TIMESTAMP_GAP_RUNS) return "settled";
    const gap: SubmissionTimeStampGap = {
      format: SUBMISSION_TIMESTAMP_GAP_FORMAT,
      submissionId,
      receiptSha256,
      run: next,
      missing: now,
    };
    const key = submissionTimeStampGapObjectHash(submissionId, next);
    // Another run wrote this place first: its record stands, and the next round reconciles.
    if (!(await put(key, gap))) ownGap((await read(key)) ?? new Uint8Array(), next);
    return "appended";
  }

  function ownGap(bytes: Uint8Array, runNumber: number): SubmissionTimeStampGap {
    const gap = decodeSubmissionTimeStampGap(bytes);
    if (
      gap?.submissionId !== submissionId ||
      gap.run !== runNumber ||
      gap.receiptSha256 !== receiptSha256
    )
      throw new StoreProblem("storage_invalid");
    return gap;
  }
}

function offCode(off: unknown): string {
  const code = isRecord(off) ? off["off"] : undefined;
  return isCode(code) ? code : "TSA_DISABLED";
}

/** What submitWork hands over once a receipt is signed and bound. */
export type SubmissionTimeStampRequest = {
  readonly institutionId: string;
  readonly submissionId: string;
  readonly receiptSha256: string;
};

export type SubmissionTimeStamping = {
  /** Starts a run in the background and returns at once; never throws. */
  readonly schedule: (request: SubmissionTimeStampRequest) => void;
  /** Resolves when every run started so far has ended (tests). */
  readonly settled: () => Promise<void>;
  /**
   * Shutdown: ends the TSA and CRL requests of every run (and of any later
   * one), then resolves once each has written its stamps or its gap record.
   */
  readonly drain: () => Promise<void>;
};

/**
 * Longest a run may wait for the TSAs and CRL servers, from its call to the
 * TSAs; its records are written after it. SUBMISSION_TSA_CONFIG of
 * external/tsa keeps the attempts within half of it, the rest is for CRLs.
 */
export const SUBMISSION_TIMESTAMP_BUDGET_MS = 60_000;

/**
 * The background runner the composition root gives submitWork: one run per
 * submission at a time in this process (a second request for one already
 * running is dropped; a later request after it ended retries what is missing).
 */
export function createSubmissionTimeStamping(deps: {
  readonly store: StampSubmissionInput["store"];
  readonly timeStamps: SubmissionTimeStamps;
  readonly budgetMs?: number;
}): SubmissionTimeStamping {
  const running = new Map<string, Promise<void>>();
  const budget = deps.budgetMs ?? SUBMISSION_TIMESTAMP_BUDGET_MS;
  const stop = new AbortController();
  const settled = async () => {
    while (running.size > 0) await Promise.all([...running.values()]);
  };
  return {
    schedule(request) {
      try {
        const key = String(request.submissionId);
        if (running.has(key)) return;
        const done = stampSubmissionReceipt({
          institutionId: request.institutionId,
          submissionId: request.submissionId,
          receiptSha256: request.receiptSha256,
          store: deps.store,
          timeStamps: deps.timeStamps,
          signal: stop.signal,
          budgetMs: budget,
        }).then(
          () => undefined,
          () => undefined,
        );
        running.set(key, done);
        void done.finally(() => running.delete(key));
      } catch {
        // A request that cannot even start never reaches the submission.
      }
    },
    settled,
    async drain() {
      stop.abort();
      await settled();
    },
  };
}
