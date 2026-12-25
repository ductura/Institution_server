// SRV-DNEVNIK-WORKER-PRAVA: the worker process's runner of the nightly chain
// check of the writing record (job evidence_nightly_chain_check of
// server/evidence/nightly-check). The job is a scheduled job of one day; the
// runner is the retention runner (../retention) under its own log events, so
// it wakes every hour, gives the job the slot that starts at midnight UTC
// (the job checks the day before), counts a slot done once the job answered,
// tries a failed slot again on the next wake and, after 24 failed wakes in a
// row, writes `worker.nightly_chain_check.stalled` at level error. The job
// asks for a dry run, so the runner calls only its `candidates`, which is the
// check itself; it writes nothing.
//
// The slots are independent: a slot the job could not finish stays open and is
// run again on every wake, and the later ones run whatever its outcome. The
// runner gives the job only the current slot, so the job handed to it here
// runs every open slot, oldest first (at most MAX_NIGHTLY_CATCH_UP_SLOTS, a
// week), and fails the wake once all of them ran, with the first failure. The
// open slots are kept in memory: after a restart the first wake checks the
// current slot only. The count of a wake is the works of the slots it closed.
//
// The breaks themselves are the job's alarm (`evidence.nightly_chain_check.alarm`,
// level error) through the log sinks the composition passes.
import type { LogEvent } from "../../log/index.ts";
import {
  createRetentionWorker,
  type RetentionJob,
  type RetentionTimers,
  type RetentionWorker,
} from "../retention/index.ts";

export const NIGHTLY_CHAIN_CHECK_EVENT_PREFIX = "worker.nightly_chain_check";
export const NIGHTLY_CHAIN_CHECK_RUN_EVENT = `${NIGHTLY_CHAIN_CHECK_EVENT_PREFIX}.run`;
export const NIGHTLY_CHAIN_CHECK_FAILED_EVENT = `${NIGHTLY_CHAIN_CHECK_EVENT_PREFIX}.failed`;
export const NIGHTLY_CHAIN_CHECK_STALLED_EVENT = `${NIGHTLY_CHAIN_CHECK_EVENT_PREFIX}.stalled`;

/** The most slots one wake runs: a week of nights behind the current one is caught up, no more. */
export const MAX_NIGHTLY_CATCH_UP_SLOTS = 7;

export type NightlyChainCheckWorkerDeps = {
  /** The job as registerNightlyChainCheck registers it. */
  readonly job: RetentionJob;
  readonly log: LogEvent;
  readonly now?: () => Date;
  readonly timers?: RetentionTimers;
  readonly intervalMs?: number;
  readonly stallAfter?: number;
};

export type NightlyChainCheckWorker = RetentionWorker;

export function createNightlyChainCheckWorker(
  deps: NightlyChainCheckWorkerDeps,
): NightlyChainCheckWorker {
  const { job } = deps;
  // The slots not finished yet, oldest first, and the last slot added; null until the first wake.
  let open: readonly number[] = [];
  let newest: number | null = null;
  const catchUp = async (slot: Date, signal: AbortSignal): Promise<number> => {
    const target = slot.getTime();
    const earliest = target - (MAX_NIGHTLY_CATCH_UP_SLOTS - 1) * job.everyMs;
    const due = open.filter((time) => time >= earliest);
    const first = newest === null ? target : Math.max(newest + job.everyMs, earliest);
    for (let next = first; next <= target; next += job.everyMs) due.push(next);
    newest = Math.max(newest ?? target, target);
    open = due;
    let checked = 0;
    let malformed: number | null = null;
    let failure: { readonly error: unknown } | null = null;
    for (const time of due) {
      try {
        const count = await job.candidates(new Date(time), signal);
        if (Number.isSafeInteger(count) && count >= 0) {
          checked += count;
          open = open.filter((other) => other !== time);
        } else malformed ??= count;
      } catch (error) {
        if (signal.aborted) throw error;
        failure ??= { error };
      }
    }
    if (failure !== null) throw failure.error;
    // The runner refuses a count that is none, so the wake is not taken for done.
    return malformed ?? checked;
  };
  return createRetentionWorker({
    jobs: [{ ...job, mode: "dry-run", candidates: catchUp, execute: catchUp }],
    log: deps.log,
    ...(deps.now === undefined ? {} : { now: deps.now }),
    ...(deps.timers === undefined ? {} : { timers: deps.timers }),
    ...(deps.intervalMs === undefined ? {} : { intervalMs: deps.intervalMs }),
    ...(deps.stallAfter === undefined ? {} : { stallAfter: deps.stallAfter }),
    eventPrefix: NIGHTLY_CHAIN_CHECK_EVENT_PREFIX,
  });
}
