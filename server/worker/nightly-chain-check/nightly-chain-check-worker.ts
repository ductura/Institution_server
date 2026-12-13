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
// A day the check could not finish is not given up when the clock passes
// into the next one: the runner gives the job only the current slot, so the
// job handed to it here first runs every slot after the last finished one
// (at most MAX_NIGHTLY_CATCH_UP_SLOTS, oldest first), and a slot that fails
// is where the next wake starts again. The first unfinished slot is kept in
// memory: after a restart the first wake checks the current slot only.
// The count of a wake is the works checked over every slot it ran.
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
  // The first slot not finished yet; null until the first wake.
  let pending: number | null = null;
  const catchUp = async (slot: Date, signal: AbortSignal): Promise<number> => {
    const target = slot.getTime();
    const earliest = target - (MAX_NIGHTLY_CATCH_UP_SLOTS - 1) * job.everyMs;
    let checked = 0;
    // A throw stops here: the slots before it stay done, the failed one is the next wake's first.
    for (let next = Math.max(pending ?? target, earliest); next <= target; next += job.everyMs) {
      pending = next;
      const count = await job.candidates(new Date(next), signal);
      if (!Number.isSafeInteger(count) || count < 0) return count;
      checked += count;
      pending = next + job.everyMs;
    }
    return checked;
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
