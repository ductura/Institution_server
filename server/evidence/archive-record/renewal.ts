// RFC 4998 renewal of the Evidence Record of one day's checkpoint note. The
// first record is one Archive Time Stamp over the hash of the note; later runs
// renew it before it can lapse: a new time stamp over the last one (timestamp
// renewal) while the hash algorithm holds, a new chain with a newer algorithm
// (hash-tree renewal) when it does not. A record is immutable per version:
// renewal writes version n + 1 and never overwrites.
//
// The ports are written out here: evidence does not import external/tsa or
// the storage adapters (docs/server-map.md §2). The composition root passes a
// time-stamper over createDailyTimeStamper's client, a verifier of CMS time
// stamp tokens and a store over the day-addressed object store. No function
// here throws: a failure is a closed outcome code, an alarm where it needs a
// human.
import {
  addHashTreeRenewal,
  addTimeStampRenewal,
  decodeEvidenceRecord,
  encodeEvidenceRecord,
  evidenceRecordInstantMs,
  HASH_ALGORITHMS,
  hashAlgorithmSize,
  hashTreeRenewalInput,
  startEvidenceRecord,
  timeStampRenewalInput,
  verifyEvidenceRecord,
  type ArchiveTimeStamp,
  type DataObjectHashes,
  type EvidenceRecord,
  type EvidenceRecordTimeStampVerifier,
  type HashAlgorithm,
  type Result,
} from "../../domain/index.ts";

const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Stored versions of one day's record; a record renewed this often is a loop, not an archive. */
const MAX_VERSION = 1000;

export type EvidenceRecordPolicy = {
  /** The algorithm of a new record and the one a renewal moves to. */
  readonly hashAlgorithm: HashAlgorithm;
  /** An ISO instant, e.g. the TSA certificate's expiry minus a margin; null for none. */
  readonly renewTimestampBefore: string | null;
  /** Algorithms no longer trusted: a record whose last chain uses one is renewed with `hashAlgorithm`. */
  readonly deprecatedHashAlgorithms: readonly HashAlgorithm[];
  /** A last time stamp older than this many days is renewed. */
  readonly maxTimestampAgeDays: number;
};

export type EvidenceRecordRenewalPlan =
  | { kind: "none" }
  | {
      kind: "timestamp";
      reason: "timestamp_too_old" | "tsa_certificate_expiring" | "generation_time_unreadable";
    }
  | {
      kind: "hashtree";
      alg: HashAlgorithm;
      reason: "algorithm_deprecated" | "algorithm_differs_from_policy";
    };

const GEN_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/u;
/** Strict UTC instant (no day that does not exist), NaN when unreadable. */
const parseInstant = (text: string): number => evidenceRecordInstantMs(text) ?? Number.NaN;

/**
 * What a record needs now. `lastGenTime` is the genTime of its last Archive
 * Time Stamp as the verifier port reports it. Hash-tree renewal comes first
 * (it also refreshes the last time stamp). A time stamp is renewed when it is
 * older than the policy allows, or when `now` passed `renewTimestampBefore`
 * and the stamp predates it (the one issued after it is the renewal, so the
 * rule does not repeat). An unreadable time is renewed, never ignored.
 */
export function planEvidenceRecordRenewal(
  record: EvidenceRecord,
  policy: EvidenceRecordPolicy,
  now: Date,
  lastGenTime: string,
): EvidenceRecordRenewalPlan {
  const lastAlg = record.archiveTimeStampSequence.at(-1)?.at(-1)?.digestAlgorithm;
  const target = policy.hashAlgorithm;
  // Never a new chain under a deprecated algorithm (it would repeat on every
  // run), and never a move to a shorter digest than the record already has.
  const targetUsable =
    !policy.deprecatedHashAlgorithms.includes(target) &&
    (lastAlg === undefined || hashAlgorithmSize(target) >= hashAlgorithmSize(lastAlg));
  if (lastAlg !== undefined && lastAlg !== target && targetUsable) {
    if (policy.deprecatedHashAlgorithms.includes(lastAlg))
      return { kind: "hashtree", alg: target, reason: "algorithm_deprecated" };
    return { kind: "hashtree", alg: target, reason: "algorithm_differs_from_policy" };
  }
  const last = parseInstant(lastGenTime);
  const current = now.getTime();
  if (Number.isNaN(last) || Number.isNaN(current))
    return { kind: "timestamp", reason: "generation_time_unreadable" };
  if (current - last > policy.maxTimestampAgeDays * DAY_MS)
    return { kind: "timestamp", reason: "timestamp_too_old" };
  if (policy.renewTimestampBefore !== null) {
    const before = parseInstant(policy.renewTimestampBefore);
    if (Number.isNaN(before) || (current >= before && last < before))
      return { kind: "timestamp", reason: "tsa_certificate_expiring" };
  }
  return { kind: "none" };
}

/** The time-stamper port: a TimeStampToken (DER ContentInfo) over `digest` of `alg`. */
export type EvidenceRecordTimeStamper = (
  digest: Uint8Array,
  alg: HashAlgorithm,
  signal: AbortSignal,
) => Promise<Result<Uint8Array>>;

export type StoredEvidenceRecord = { readonly version: number; readonly bytes: Uint8Array };

/**
 * The record store, one immutable object per day and version. `read` gives the
 * highest version or null; `put` writes exactly that version: the same bytes
 * again are `existing`, other bytes under it an error with the code
 * `VERSION_CONFLICT`. The composition root maps it onto the day-addressed
 * object store (README).
 */
export type EvidenceRecordStore = {
  read(day: string): Promise<Result<StoredEvidenceRecord | null>>;
  put(day: string, version: number, bytes: Uint8Array): Promise<Result<"stored" | "existing">>;
};

export type EvidenceRecordFailure =
  | "input_invalid"
  | "policy_invalid"
  | "aborted"
  | "store_unavailable"
  | "version_conflict"
  | "stored_record_invalid"
  | "stored_record_unverifiable"
  | "time_stamp_unavailable"
  | "renewal_unverifiable";

export type EvidenceRecordAlarm = {
  readonly day: string;
  readonly code: EvidenceRecordFailure;
};

export type EvidenceRecordRenewalOutcome =
  | { status: "created"; version: number; stored: "stored" | "existing" }
  | {
      status: "renewed";
      version: number;
      kind: "timestamp" | "hashtree";
      stored: "stored" | "existing";
    }
  | { status: "unchanged"; version: number }
  | { status: "failed"; code: EvidenceRecordFailure };

export type EvidenceRecordRenewalDeps = {
  readonly policy: EvidenceRecordPolicy;
  readonly timeStamper: EvidenceRecordTimeStamper;
  readonly verifyTimeStamp: EvidenceRecordTimeStampVerifier;
  readonly store: EvidenceRecordStore;
  /** Raises the alarm to the operators. Never throws into the job. */
  readonly alarm: (event: EvidenceRecordAlarm) => void;
  readonly now: () => Date;
};

export type EvidenceRecordRenewal = {
  /**
   * Creates or renews the record of `day`. `dataObjectHashes` is the hash of
   * the day's checkpoint note under every algorithm the record uses and the
   * policy's. Never throws.
   */
  renewDay(
    day: string,
    dataObjectHashes: DataObjectHashes,
    signal: AbortSignal,
  ): Promise<EvidenceRecordRenewalOutcome>;
};

const ALARMING: ReadonlySet<EvidenceRecordFailure> = new Set([
  "store_unavailable",
  "version_conflict",
  "stored_record_invalid",
  "stored_record_unverifiable",
  "time_stamp_unavailable",
  "renewal_unverifiable",
]);

/**
 * A policy the job can follow: a known target algorithm that is not itself
 * deprecated (else every run would start another deprecated chain, up to the
 * chain limit), a positive age and a real instant for renewTimestampBefore.
 */
function policyValid(policy: EvidenceRecordPolicy): boolean {
  return (
    (HASH_ALGORITHMS as readonly string[]).includes(policy.hashAlgorithm) &&
    !policy.deprecatedHashAlgorithms.includes(policy.hashAlgorithm) &&
    Number.isFinite(policy.maxTimestampAgeDays) &&
    policy.maxTimestampAgeDays > 0 &&
    (policy.renewTimestampBefore === null ||
      evidenceRecordInstantMs(policy.renewTimestampBefore) !== null)
  );
}

function hashesValid(hashes: DataObjectHashes, algs: readonly HashAlgorithm[]): boolean {
  return algs.every((alg) => hashes[alg] instanceof Uint8Array);
}

export function createEvidenceRecordRenewal(
  deps: EvidenceRecordRenewalDeps,
): EvidenceRecordRenewal {
  const { policy, timeStamper, verifyTimeStamp, store } = deps;

  const failed = (day: string, code: EvidenceRecordFailure): EvidenceRecordRenewalOutcome => {
    if (ALARMING.has(code)) {
      try {
        deps.alarm({ day, code });
      } catch {
        // An alarm that throws must not fail the day.
      }
    }
    return { status: "failed", code };
  };

  async function stamp(
    digest: Uint8Array,
    alg: HashAlgorithm,
    signal: AbortSignal,
  ): Promise<Uint8Array | null> {
    try {
      const token = await timeStamper(digest, alg, signal);
      return token.ok ? token.value : null;
    } catch {
      return null;
    }
  }

  async function renewDayUnsafe(
    day: string,
    hashes: DataObjectHashes,
    signal: AbortSignal,
  ): Promise<EvidenceRecordRenewalOutcome> {
    if (!DAY.test(day)) return failed(day, "input_invalid");
    if (!policyValid(policy)) return failed(day, "policy_invalid");
    if (!hashesValid(hashes, [policy.hashAlgorithm])) return failed(day, "input_invalid");
    if (signal.aborted) return failed(day, "aborted");

    const read = await store.read(day);
    if (!read.ok) return failed(day, "store_unavailable");
    const latest = read.value;

    let record: EvidenceRecord;
    let version: number;
    let kind: "created" | "timestamp" | "hashtree";
    if (latest === null) {
      const digest = hashes[policy.hashAlgorithm]!;
      const token = await stamp(digest, policy.hashAlgorithm, signal);
      if (signal.aborted) return failed(day, "aborted");
      if (token === null) return failed(day, "time_stamp_unavailable");
      const started = startEvidenceRecord({
        digestAlgorithm: policy.hashAlgorithm,
        reducedHashtree: [],
        timeStamp: token,
      });
      if (!started.ok) return failed(day, "time_stamp_unavailable");
      record = started.value;
      version = 1;
      kind = "created";
    } else {
      if (latest.version < 1 || latest.version >= MAX_VERSION)
        return failed(day, "stored_record_invalid");
      const decoded = decodeEvidenceRecord(latest.bytes);
      if (!decoded.ok) return failed(day, "stored_record_invalid");
      const algs = decoded.value.digestAlgorithms;
      if (!hashesValid(hashes, algs)) return failed(day, "input_invalid");
      // The last stamp must be valid now; each earlier one at the time of the next.
      const checked = verifyEvidenceRecord(
        decoded.value,
        hashes,
        verifyTimeStamp,
        deps.now().toISOString(),
      );
      if (!checked.ok) return failed(day, "stored_record_unverifiable");
      const plan = planEvidenceRecordRenewal(
        decoded.value,
        policy,
        deps.now(),
        checked.value.lastGenTime,
      );
      if (plan.kind === "none") return { status: "unchanged", version: latest.version };

      let next: ArchiveTimeStamp;
      if (plan.kind === "timestamp") {
        const input = timeStampRenewalInput(decoded.value);
        if (!input.ok) return failed(day, "stored_record_invalid");
        const token = await stamp(input.value.digest, input.value.digestAlgorithm, signal);
        if (signal.aborted) return failed(day, "aborted");
        if (token === null) return failed(day, "time_stamp_unavailable");
        next = {
          digestAlgorithm: input.value.digestAlgorithm,
          reducedHashtree: [],
          timeStamp: token,
        };
      } else {
        const input = hashTreeRenewalInput(
          hashes[plan.alg]!,
          decoded.value.archiveTimeStampSequence,
          plan.alg,
        );
        if (!input.ok) return failed(day, "stored_record_invalid");
        const token = await stamp(input.value, plan.alg, signal);
        if (signal.aborted) return failed(day, "aborted");
        if (token === null) return failed(day, "time_stamp_unavailable");
        next = { digestAlgorithm: plan.alg, reducedHashtree: [], timeStamp: token };
      }
      const renewed =
        plan.kind === "timestamp"
          ? addTimeStampRenewal(decoded.value, next)
          : addHashTreeRenewal(decoded.value, next);
      if (!renewed.ok) return failed(day, "renewal_unverifiable");
      record = renewed.value;
      version = latest.version + 1;
      kind = plan.kind;
    }

    // The new record is encoded, read back and verified in full before it is stored.
    const encoded = encodeEvidenceRecord(record);
    if (!encoded.ok) return failed(day, "renewal_unverifiable");
    const reread = decodeEvidenceRecord(encoded.value);
    // The clock is read again after the new stamp, which must not be in the future.
    if (
      !reread.ok ||
      !verifyEvidenceRecord(reread.value, hashes, verifyTimeStamp, deps.now().toISOString()).ok
    )
      return failed(day, "renewal_unverifiable");
    if (signal.aborted) return failed(day, "aborted");

    const put = await store.put(day, version, encoded.value);
    if (!put.ok)
      return failed(
        day,
        put.error.code === "VERSION_CONFLICT" ? "version_conflict" : "store_unavailable",
      );
    return kind === "created"
      ? { status: "created", version, stored: put.value }
      : { status: "renewed", version, kind, stored: put.value };
  }

  return {
    async renewDay(day, dataObjectHashes, signal) {
      try {
        return await renewDayUnsafe(day, dataObjectHashes, signal);
      } catch {
        // A port that throws is an unavailable store, never a failed job.
        return failed(day, "store_unavailable");
      }
    },
  };
}
