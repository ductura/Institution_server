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
  return createRetentionWorker({
    jobs: [deps.job],
    log: deps.log,
    ...(deps.now === undefined ? {} : { now: deps.now }),
    ...(deps.timers === undefined ? {} : { timers: deps.timers }),
    ...(deps.intervalMs === undefined ? {} : { intervalMs: deps.intervalMs }),
    ...(deps.stallAfter === undefined ? {} : { stallAfter: deps.stallAfter }),
    eventPrefix: NIGHTLY_CHAIN_CHECK_EVENT_PREFIX,
  });
}
