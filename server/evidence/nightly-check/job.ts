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

/** The id of an evidence package, as the database writes it. */
const PACKAGE_ID = /^[a-z0-9][a-z0-9_-]{0,127}$/u;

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
  /** `check_threw`: the check of this work threw instead of answering; it is never counted intact. */
  readonly problem: ChainVerifyProblem | ChainReadProblem | "check_threw";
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
  | "chain_unavailable"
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

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** Absent, null, or a 1-based segment with one of the two closed fields. */
function isReceiptMismatch(value: unknown): value is NightlyReceiptMismatch | null | undefined {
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
function safely<T>(sink: ((value: T) => void) | undefined, value: T): void {
  try {
    sink?.(value);
  } catch {
    // The alarm or report sink failed; the check stands.
  }
}

/** Checks every work changed on the day the slot closes; returns the number of works checked. */
export async function runNightlyChainCheck(
  deps: NightlyChainCheckDeps,
  slot: Date,
  signal: AbortSignal,
): Promise<NightlyChainCheckSummary> {
  const fail = (code: NightlyChainCheckProblem): Error =>
    deps.fail ? deps.fail(code) : new NightlyChainCheckError(code);
  const day = nightlyCheckDay(slot);
  if (day === null) throw fail("day_invalid");
  const from = new Date(slot.getTime() - DAY_MS);
  const page = deps.pageSize ?? NIGHTLY_CHAIN_CHECK_PAGE;

  let checked = 0;
  let broken = 0;
  let gone = 0;
  let pendingSegments = 0;
  let listed = 0;
  let after: string | null = null;
  const verifyReceipt = createReceiptRunVerifier();
  for (;;) {
    if (signal.aborted) throw fail("aborted");
    let ids: readonly string[];
    try {
      ids = await deps.listWorks(from, slot, after, page, signal);
    } catch {
      throw fail("works_unavailable");
    }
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
    listed += ids.length;
    if (listed > MAX_NIGHTLY_CHAIN_CHECK_WORKS) throw fail("too_many_works");

    for (const evidencePackageId of ids) {
      if (signal.aborted) throw fail("aborted");
      let read: NightlyChainRead;
      try {
        read = await deps.readChain(evidencePackageId, signal);
      } catch {
        throw fail("chain_unavailable");
      }
      if (read?.status === "not_found") {
        gone += 1;
        continue;
      }
      // An unread work is never counted as checked: the slot fails and runs again.
      if (read?.status !== "found") throw fail("chain_unavailable");
      const chain = readChainShape(read.chain);
      if (chain === null) throw fail("chain_unavailable");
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
      checked += 1;
      pendingSegments += chain.pendingSegments;
      if (alarm !== null) {
        broken += 1;
        safely(deps.alarm, { day, evidencePackageId, ...alarm });
      }
    }
    if (ids.length < page) break;
    after = ids[ids.length - 1]!;
  }

  const summary: NightlyChainCheckSummary = { day, checked, broken, gone, pendingSegments };
  safely(deps.report, summary);
  return summary;
}

/**
 * The job definition. It changes nothing, so it asks for the dry run and
 * `candidates` is the check; `execute` is the same check, for a runner that
 * calls it. Both return the number of works checked.
 */
export function nightlyChainCheckJob(deps: NightlyChainCheckDeps): NightlyChainCheckJob {
  const check = async (slot: Date, signal: AbortSignal) =>
    (await runNightlyChainCheck(deps, slot, signal)).checked;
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
