// SRV-DNEVNIK-NOCNA-PROVJERA: the nightly check of the writing record. Once a
// day, for the slot that starts at midnight UTC, the job lists every work
// whose evidence package took a segment, or had a segment's receipt signed,
// during the day before and checks the
// chain of each with verifyEvidenceChainSource (../chain-verify), the same
// function the offline CLI runs (scripts/evidence-verify --chain): the hash
// chain against the recorded head, one signed receipt per segment bound to
// it, and the replay of the steps from the starting document. Every receipt
// must name the package that was asked for and the domain the worker serves
// (SRV-DNEVNIK-WORKER-PRAVA): one that names another is an alarm for that work
// (`receipt_segment_mismatch`), never a receipt of it and never a failed night.
//
// The outcome of each work is independent of the others. A run of the slot
// reads every work once, whatever the outcome of the one before. A work that
// cannot be read for a reason of its own stays unverified: its own count,
// never among the checked or the broken, and one alarm (`unreadable`) with a
// closed reason. When the reason may pass, the slot stays open
// (`chain_unavailable`) and its next run reads only the works still unread: a
// work already checked is neither read nor raised again. The number of
// readings is bounded, so a slot always closes: a few when the storage answers
// for other objects, more when the reader's direct check says that it does not
// (`storage_not_answering`). What is not one work's (the list, the keys, a
// stopped worker, a database that does not answer) ends the run, and the next
// one goes on from there.
//
// The result is the number of checked works; every break is an alarm with a
// closed code and its place (segment, event number, a closed reason or
// receipt field name) and the opaque id of the evidence package, never a
// segment, a text, a person or a key. The job writes nothing, opens no route
// and asks for no right of its own: it reads through two ports the worker's
// composition gives, so its mode is "dry-run" and the schedule's dry run
// (`candidates`) is the check itself.
//
// As in server/evidence/daily-root, the types below are the shapes of the
// schedule's, written out here: no production file outside the queue folder
// may name it (server/database/registry-boundary.test.ts).
import type { EvidenceChainHeadV2, EvidenceDomainKey, JcsJsonValue } from "../../domain/index.ts";
import {
  verifyEvidenceChainSource,
  type ChainBreak,
  type ChainExpected,
  type ChainReadProblem,
  type ChainStepReplayers,
  type ChainVerifyProblem,
} from "../chain-verify/index.ts";
import { DAY_MS, dayOf } from "../daily-root/index.ts";
import { createReceiptRunVerifier } from "../receipt-run/index.ts";

export const NIGHTLY_CHAIN_CHECK_JOB = "evidence_nightly_chain_check";
/** One slot a day, from midnight UTC; the slot checks the day before. */
export const NIGHTLY_CHAIN_CHECK_EVERY_MS = DAY_MS;
/** Works asked of the list port at a time. */
export const NIGHTLY_CHAIN_CHECK_PAGE = 500;
/** The most works one slot checks; one more fails the slot (`too_many_works`), never a silent cut. */
export const MAX_NIGHTLY_CHAIN_CHECK_WORKS = 1_000_000;

/** How many runs of a slot read a work whose reason may pass, the first reading included. */
export const MAX_NIGHTLY_READ_ATTEMPTS = 3;
/**
 * The same while the institution's storage does not answer: three days of
 * hourly runs, well inside the week the worker keeps a slot open.
 */
export const MAX_NIGHTLY_OUTAGE_READ_ATTEMPTS = 72;
/** The progress of an open slot is kept this long after the slot; the worker gives it up sooner. */
export const KEEP_PROGRESS_MS = 7 * DAY_MS;

/** Why a work stayed unverified: a closed list, never the text of an error. */
export const NIGHTLY_UNREADABLE_REASONS = [
  "database_source_failed",
  "database_invalid_row",
  "database_invalid_request",
  "storage_unavailable",
  "storage_not_answering",
  "storage_object_invalid",
  "too_large",
  "malformed",
  "read_failed",
] as const;
export type NightlyUnreadableReason = (typeof NIGHTLY_UNREADABLE_REASONS)[number];

/** The readings a reason that may pass is given; every other reason is the work's own and final at once. */
export const READINGS_OF: ReadonlyMap<NightlyUnreadableReason, number> = new Map([
  ["database_source_failed", MAX_NIGHTLY_READ_ATTEMPTS],
  ["storage_unavailable", MAX_NIGHTLY_READ_ATTEMPTS],
  ["read_failed", MAX_NIGHTLY_READ_ATTEMPTS],
  ["storage_not_answering", MAX_NIGHTLY_OUTAGE_READ_ATTEMPTS],
]);

/**
 * The failed readings of one work: those its storage did not answer and all
 * others. Neither is ever set back, so reasons that take turns still end.
 */
export type NightlyReadings = {
  readonly outage: number;
  readonly own: number;
};
export const NO_READINGS: NightlyReadings = { outage: 0, own: 0 };

/** The id of an evidence package, as the database writes it. */
export const PACKAGE_ID = /^[a-z0-9][a-z0-9_-]{0,127}$/u;

/**
 * The list port: the evidence packages of the worker's domain that took at
 * least one segment, or had the receipt of at least one segment signed, in
 * [from, to), ordered by id, each id after `after` (null: from the first), at
 * most `limit`. The second half is what checks a segment still waiting for
 * the signer when its day's slot ran (the last ones before midnight, or a
 * whole day while the signer stalls): its receipt is signed on a later day,
 * and the slot of that day lists the work again and checks it.
 */
export type NightlyWorksReader = (
  from: Date,
  to: Date,
  after: string | null,
  limit: number,
  signal: AbortSignal,
) => Promise<readonly string[]>;

/**
 * One package's chain through its last confirmed segment (the last whose
 * receipt is signed), as the evidence export reads it: the stored segment
 * bytes in chain order, the signed receipts v2 as parsed JSON, the head the
 * server recorded for that segment, the starting document (null: revision 0)
 * and the keys of the domain. `pendingSegments` are the later segments whose
 * receipts still wait for the signer; they are counted, not checked.
 */
export type NightlyChain = {
  readonly segments: readonly Uint8Array[];
  readonly receipts: readonly unknown[];
  readonly head: EvidenceChainHeadV2 | null;
  readonly initialDocument: { readonly document: JcsJsonValue } | null;
  readonly keys: readonly EvidenceDomainKey[];
  readonly pendingSegments: number;
  /**
   * The first confirmed receipt the reader found naming another package or
   * domain than the one asked for (its 1-based segment and the field), or
   * null; the job raises it as `receipt_segment_mismatch` for this work.
   */
  readonly receiptMismatch?: NightlyReceiptMismatch | null;
};

/** A receipt the reader found bound to another package or domain. */
export type NightlyReceiptMismatch = {
  readonly segment: number;
  readonly detail: "evidencePackageId" | "evidenceDomainId";
};

export type NightlyChainRead =
  | { readonly status: "found"; readonly chain: NightlyChain }
  /** The package is gone since it was listed (an erasure); not a break. */
  | { readonly status: "not_found" }
  /**
   * Not read. `aborted` and `keys_unavailable` end the run; every other
   * reason concerns this work (NIGHTLY_UNREADABLE_REASONS; one outside the
   * list is recorded as `read_failed`).
   */
  | { readonly status: "unavailable"; readonly reason: string };

export type NightlyChainReader = (
  evidencePackageId: string,
  signal: AbortSignal,
) => Promise<NightlyChainRead>;

/** One break: the closed code and its place. */
export type NightlyChainAlarm = {
  /** The day the slot checks (YYYY-MM-DD). */
  readonly day: string;
  readonly evidencePackageId: string;
  /**
   * `check_threw`: the check of this work threw instead of answering; it is never counted intact.
   * `unreadable`: the work stayed unverified, `at.detail` is a NightlyUnreadableReason.
   */
  readonly problem: ChainVerifyProblem | ChainReadProblem | "check_threw" | "unreadable";
  readonly at: ChainBreak | null;
};

/** What one slot found: counts only. */
export type NightlyChainCheckSummary = {
  readonly day: string;
  /** Works whose whole confirmed chain was checked, intact or broken. */
  readonly checked: number;
  /** Of those, works with a break (one alarm each). */
  readonly broken: number;
  /** Listed works that were gone when read. */
  readonly gone: number;
  /** Works that could not be read, one alarm each; never among the checked or the broken. */
  readonly unverified: number;
  /**
   * Segments after the last confirmed one, not checked yet: the slot of the
   * day their receipts are signed lists the work again (NightlyWorksReader).
   */
  readonly pendingSegments: number;
};

export type NightlyChainCheckProblem =
  | "day_invalid"
  | "works_malformed"
  | "works_unavailable"
  | "too_many_works"
  /** Works are still unread and may be readable later: the slot stays open. */
  | "chain_unavailable"
  | "keys_unavailable"
  | "aborted";

/** A failure of the slot by a closed code; the schedule stores the code as the job's outcome. */
export class NightlyChainCheckError extends Error {
  readonly code: NightlyChainCheckProblem;
  constructor(code: NightlyChainCheckProblem) {
    super(code);
    this.name = "NightlyChainCheckError";
    this.code = code;
  }
}

export type NightlyChainCheckDeps = {
  /**
   * The evidence domain the worker serves (its configuration, never a field of
   * the record): every receipt must name it and the package it was read for.
   */
  readonly evidenceDomainId: string;
  readonly listWorks: NightlyWorksReader;
  /**
   * The server's step replayers, bound with chainStepReplayers over the
   * factories of external/storage: the same the CLI passes
   * (SERVER_CHAIN_REPLAYERS of scripts/evidence-verify).
   */
  readonly replayers: ChainStepReplayers;
  readonly readChain: NightlyChainReader;
  /** Raises the alarm of one break; the composition sends it to the operators. Never throws into the job. */
  readonly alarm: (event: NightlyChainAlarm) => void;
  /** The counts of a finished slot. Never throws into the job. */
  readonly report?: (summary: NightlyChainCheckSummary) => void;
  /**
   * Turns a closed code into the error the job throws. The composition root
   * passes `(code) => new ScheduledJobError(code)`, so the schedule records the
   * code itself; by default a NightlyChainCheckError.
   */
  readonly fail?: (code: NightlyChainCheckProblem) => Error;
  /** Works per page of the list port; tests use a small one. */
  readonly pageSize?: number;
};

/** The shape of the schedule's ScheduledJobDefinition. */
export type NightlyChainCheckJob = {
  readonly name: string;
  readonly mode: "execute" | "dry-run";
  readonly everyMs: number;
  readonly candidates: (slot: Date, signal: AbortSignal) => Promise<number>;
  readonly execute: (slot: Date, signal: AbortSignal) => Promise<number>;
};

/** The shape of the schedule's registerScheduledJob. */
export type RegisterNightlyJob = (definition: NightlyChainCheckJob) => void;

/** The UTC day the slot that starts at `slot` checks: the day before it; null for any other instant. */
export function nightlyCheckDay(slot: Date): string | null {
  const time = slot.getTime();
  if (!Number.isFinite(time) || time % DAY_MS !== 0 || time < DAY_MS) return null;
  return dayOf(time - DAY_MS);
}

export const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** Absent, null, or a 1-based segment with one of the two closed fields. */
export function isReceiptMismatch(
  value: unknown,
): value is NightlyReceiptMismatch | null | undefined {
  if (value === undefined || value === null) return true;
  if (typeof value !== "object") return false;
  const { segment, detail } = value as Partial<NightlyReceiptMismatch>;
  return (
    isCount(segment) &&
    segment >= 1 &&
    (detail === "evidencePackageId" || detail === "evidenceDomainId")
  );
}

/** A read the port answered, checked before it is used; null when its shape is wrong. */
function readChainShape(value: unknown): NightlyChain | null {
  if (typeof value !== "object" || value === null) return null;
  const { segments, receipts, keys, head, initialDocument, pendingSegments, receiptMismatch } =
    value as Partial<NightlyChain>;
  if (
    !Array.isArray(segments) ||
    !segments.every((segment) => segment instanceof Uint8Array) ||
    !Array.isArray(receipts) ||
    !Array.isArray(keys) ||
    !isCount(pendingSegments) ||
    !isReceiptMismatch(receiptMismatch) ||
    (receiptMismatch != null && receiptMismatch.segment > receipts.length) ||
    head === undefined ||
    initialDocument === undefined ||
    (initialDocument !== null &&
      (typeof initialDocument !== "object" || !("document" in initialDocument)))
  )
    return null;
  return value as NightlyChain;
}

/** Calls a sink of the composition; a sink that fails never undoes or fails the check. */
export function safely<T>(sink: ((value: T) => void) | undefined, value: T): void {
  try {
    sink?.(value);
  } catch {
    // The alarm or report sink failed; the check stands.
  }
}

/** What the runs of one slot have done so far; the next run goes on from it. */
export type NightlyChainCheckProgress = {
  /** The last work taken from the list; null before the first. */
  after: string | null;
  allListed: boolean;
  listed: number;
  checked: number;
  broken: number;
  gone: number;
  unverified: number;
  pendingSegments: number;
  /** The works to read again, with the number of failed readings. */
  readonly unread: Map<string, NightlyReadings>;
};

export const newNightlyProgress = (): NightlyChainCheckProgress => ({
  after: null,
  allListed: false,
  listed: 0,
  checked: 0,
  broken: 0,
  gone: 0,
  unverified: 0,
  pendingSegments: 0,
  unread: new Map(),
});

/**
 * One run of the slot: reads every work of the day not read yet, then once
 * more each work an earlier run could not read. Returns the summary when the
 * slot is closed and throws `chain_unavailable` while works stay unread.
 */
export async function runNightlyChainCheck(
  deps: NightlyChainCheckDeps,
  slot: Date,
  signal: AbortSignal,
  progress: NightlyChainCheckProgress = newNightlyProgress(),
): Promise<NightlyChainCheckSummary> {
  const fail = (code: NightlyChainCheckProblem): Error =>
    deps.fail ? deps.fail(code) : new NightlyChainCheckError(code);
  const day = nightlyCheckDay(slot);
  if (day === null) throw fail("day_invalid");
  const from = new Date(slot.getTime() - DAY_MS);
  const page = deps.pageSize ?? NIGHTLY_CHAIN_CHECK_PAGE;
  const verifyReceipt = createReceiptRunVerifier();

  const list = async (after: string | null, limit: number): Promise<readonly string[]> => {
    try {
      return await deps.listWorks(from, slot, after, limit, signal);
    } catch {
      throw fail(signal.aborted ? "aborted" : "works_unavailable");
    }
  };

  /** Reads one work; what is not one work's failure ends the run. */
  const readWork = async (
    id: string,
  ): Promise<NightlyChain | "gone" | { readonly reason: NightlyUnreadableReason }> => {
    if (signal.aborted) throw fail("aborted");
    let read: NightlyChainRead;
    try {
      read = await deps.readChain(id, signal);
    } catch {
      if (signal.aborted) throw fail("aborted");
      return { reason: "read_failed" };
    }
    if (read?.status === "not_found") return "gone";
    if (read?.status === "found") return readChainShape(read.chain) ?? { reason: "malformed" };
    if (read?.status !== "unavailable") return { reason: "malformed" };
    if (signal.aborted || read.reason === "aborted") throw fail("aborted");
    if (read.reason === "keys_unavailable") throw fail("keys_unavailable");
    const { reason } = read;
    return {
      reason: NIGHTLY_UNREADABLE_REASONS.find((known) => known === reason) ?? "read_failed",
    };
  };

  const checkWork = async (evidencePackageId: string, chain: NightlyChain): Promise<void> => {
    let alarm: Pick<NightlyChainAlarm, "problem" | "at"> | null;
    const expected: ChainExpected = {
      evidencePackageId,
      evidenceDomainId: deps.evidenceDomainId,
    };
    try {
      const mismatch = chain.receiptMismatch ?? null;
      const result =
        mismatch !== null
          ? ({
              ok: false,
              problem: "receipt_segment_mismatch",
              at: { segment: mismatch.segment, sequence: null, detail: mismatch.detail },
            } as const)
          : await verifyEvidenceChainSource(
              {
                segments: chain.segments,
                head: chain.head,
                receiptCount: chain.receipts.length,
                receipt: async (index) => ({ ok: true, value: chain.receipts[index] }),
                initialDocument: async () => ({ ok: true, value: chain.initialDocument }),
                keys: chain.keys,
                expected,
              },
              deps.replayers,
              verifyReceipt,
            );
      alarm = result.ok ? null : { problem: result.problem, at: result.at };
    } catch {
      // One work whose check throws is its own alarm; the other works of the day are still checked.
      alarm = { problem: "check_threw", at: null };
    }
    progress.checked += 1;
    progress.pendingSegments += chain.pendingSegments;
    if (alarm !== null) {
      progress.broken += 1;
      safely(deps.alarm, { day, evidencePackageId, ...alarm });
    }
  };

  /** Reads and checks one work, once; the failure of one never stops the others. */
  const attempt = async (id: string): Promise<void> => {
    const read = await readWork(id);
    if (read === "gone" || !("reason" in read)) {
      if (read === "gone") progress.gone += 1;
      else await checkWork(id, read);
      progress.unread.delete(id);
      return;
    }
    // The list is the direct check of the database: when it does not answer either, the run ends.
    if (read.reason === "database_source_failed") await list(null, 1);
    // Each kind on its own: the readings an outage took are not the work's.
    const spent = progress.unread.get(id) ?? NO_READINGS;
    const kind = read.reason === "storage_not_answering" ? "outage" : "own";
    const readings = { ...spent, [kind]: spent[kind] + 1 };
    if (readings[kind] < (READINGS_OF.get(read.reason) ?? 1)) {
      progress.unread.set(id, readings);
      return;
    }
    progress.unread.delete(id);
    progress.unverified += 1;
    safely(deps.alarm, {
      day,
      evidencePackageId: id,
      problem: "unreadable",
      at: { segment: null, sequence: null, detail: read.reason },
    });
  };

  const again = [...progress.unread.keys()];
  while (!progress.allListed) {
    if (signal.aborted) throw fail("aborted");
    const { after } = progress;
    const ids = await list(after, page);
    // Ids in order, each after the cursor, at most a page: anything else is not this port's answer.
    if (
      !Array.isArray(ids) ||
      ids.length > page ||
      !ids.every(
        (id, index) =>
          typeof id === "string" &&
          PACKAGE_ID.test(id) &&
          (index === 0 ? after === null || id > after : id > ids[index - 1]!),
      )
    )
      throw fail("works_malformed");
    if (progress.listed + ids.length > MAX_NIGHTLY_CHAIN_CHECK_WORKS) throw fail("too_many_works");
    for (const id of ids) {
      // Unread until it is read: a run that ends here leaves it for the next one, after the others.
      progress.unread.set(id, NO_READINGS);
      progress.after = id;
      progress.listed += 1;
      await attempt(id);
    }
    progress.allListed = ids.length < page;
  }
  // The works an earlier run could not read come after all the others.
  for (const id of again) await attempt(id);
  if (progress.unread.size > 0) throw fail("chain_unavailable");

  const { checked, broken, gone, unverified, pendingSegments } = progress;
  const summary: NightlyChainCheckSummary = {
    day,
    checked,
    broken,
    gone,
    unverified,
    pendingSegments,
  };
  safely(deps.report, summary);
  return summary;
}

/**
 * The job definition. It changes nothing, so it asks for the dry run and
 * `candidates` is the check; `execute` is the same check, for a runner that
 * calls it. Both return the number of works checked. The progress of a slot
 * still open is kept here, in memory: after a restart the slot starts anew.
 */
export function nightlyChainCheckJob(deps: NightlyChainCheckDeps): NightlyChainCheckJob {
  const open = new Map<number, NightlyChainCheckProgress>();
  const check = async (slot: Date, signal: AbortSignal) => {
    const time = slot.getTime();
    for (const other of open.keys()) if (other < time - KEEP_PROGRESS_MS) open.delete(other);
    const progress = open.get(time) ?? newNightlyProgress();
    open.set(time, progress);
    const { checked } = await runNightlyChainCheck(deps, slot, signal, progress);
    open.delete(time);
    return checked;
  };
  return Object.freeze({
    name: NIGHTLY_CHAIN_CHECK_JOB,
    mode: "dry-run",
    everyMs: NIGHTLY_CHAIN_CHECK_EVERY_MS,
    candidates: check,
    execute: check,
  });
}

/** Registers the job with the schedule (SRV-1303), as registerDailyRoot does. */
export function registerNightlyChainCheck(
  register: RegisterNightlyJob,
  deps: NightlyChainCheckDeps,
): void {
  register(nightlyChainCheckJob(deps));
}
