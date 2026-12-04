// EVID-ULOGE-BAZE: the worker's nightly check of the evidence and log chains,
// and the alarm when one of them is broken or a process login can reach an
// owner role.
//
// Once a day, for the slot that starts at midnight UTC, it asks the main
// database (app.worker_record_chain_check, which also stores the counts for
// the slot) and, when the worker has the reader's login of the logs database,
// the logs database (log_chain_verify and log_owner_separation_problems). The
// worker wakes every `intervalMs`; a slot is done once every configured check
// answered, so a database that did not answer is asked again on the next
// wake, and a second replica's call for the same slot answers the stored
// count.
//
// One log line per checked slot, counts only: `worker.chain_check.pass` when
// every count is 0, `worker.chain_check.alarm` at level error when any is not
// (the alarm), `worker.chain_check.unavailable` when a check did not answer.
// A check that keeps not answering (a table grown past the pool's statement
// timeout, a login taken away) must not stay a warning for ever: after
// `stallAfter` wakes in a row without an answer (a day at the default
// interval), and again after every further `stallAfter`, the worker logs
// `worker.chain_check.stalled` at level error.
import type { LogEvent } from "../../log/index.ts";

export const CHAIN_CHECK_PASS_EVENT = "worker.chain_check.pass";
export const CHAIN_CHECK_ALARM_EVENT = "worker.chain_check.alarm";
export const CHAIN_CHECK_UNAVAILABLE_EVENT = "worker.chain_check.unavailable";
export const CHAIN_CHECK_STALLED_EVENT = "worker.chain_check.stalled";

const DAY_MS = 86_400_000;
export const MAX_CHAIN_CHECK_INTERVAL_MS = 6 * 3_600_000;
export const DEFAULT_CHAIN_CHECK_INTERVAL_MS = 3_600_000;
export const DEFAULT_CHAIN_CHECK_STALL_AFTER = 24;
export const MAX_CHAIN_CHECK_STALL_AFTER = 1000;

type Unavailable = { status: "unavailable"; reason: string };

/** The shape of server/database's EvidenceChainCheck. */
export type EvidenceChainCheckPort = {
  record(slot: Date): Promise<{ status: "checked"; problems: number } | Unavailable>;
};

/** The shape of server/database's LogsChainCheck. */
export type LogsChainCheckPort = {
  check(): Promise<{ status: "checked"; chain: number; separation: number } | Unavailable>;
};

export type ChainCheckTimers = {
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

export type ChainCheckWorkerDeps = {
  evidence: EvidenceChainCheckPort;
  /** The logs database's check; null when the worker has no reader login for it. */
  logs: LogsChainCheckPort | null;
  log: LogEvent;
  now?: () => Date;
  timers?: ChainCheckTimers;
  intervalMs?: number;
  /** Wakes in a row without an answer before the stalled alarm. */
  stallAfter?: number;
};

export type ChainCheckSummary = {
  /** The start of the slot (ISO 8601, midnight UTC). */
  slot: string;
  /** Problems in the main database; null when it did not answer. */
  evidence: number | null;
  /** Breaks of the log chain; null when not configured or it did not answer. */
  logChain: number | null;
  /** Problems of the logs owner separation; null as logChain. */
  logSeparation: number | null;
  logsConfigured: boolean;
};

export type ChainCheckWorker = {
  /** Checks the current slot unless it is done; null when done or stopped. */
  runPass(): Promise<ChainCheckSummary | null>;
  start(): void;
  stop(): Promise<void>;
};

/** Midnight UTC of the day `at` is in. */
export function chainCheckSlot(at: Date): Date {
  return new Date(Math.floor(at.getTime() / DAY_MS) * DAY_MS);
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const DEFAULT_TIMERS: ChainCheckTimers = {
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function createChainCheckWorker(deps: ChainCheckWorkerDeps): ChainCheckWorker {
  const { evidence, logs, log } = deps;
  if (typeof log !== "function") throw new TypeError("chainCheckWorker: log is required");
  if (typeof evidence?.record !== "function")
    throw new TypeError("chainCheckWorker: evidence is required");
  if (logs !== null && typeof logs?.check !== "function")
    throw new TypeError("chainCheckWorker: logs must be a check or null");
  const intervalMs = deps.intervalMs ?? DEFAULT_CHAIN_CHECK_INTERVAL_MS;
  if (
    !Number.isSafeInteger(intervalMs) ||
    intervalMs < 1 ||
    intervalMs > MAX_CHAIN_CHECK_INTERVAL_MS
  )
    throw new RangeError("chainCheckWorker: invalid interval");
  const stallAfter = deps.stallAfter ?? DEFAULT_CHAIN_CHECK_STALL_AFTER;
  if (
    !Number.isSafeInteger(stallAfter) ||
    stallAfter < 1 ||
    stallAfter > MAX_CHAIN_CHECK_STALL_AFTER
  )
    throw new RangeError("chainCheckWorker: invalid stallAfter");
  const now = deps.now ?? (() => new Date());
  const timers = deps.timers ?? DEFAULT_TIMERS;

  let done: number | null = null;
  // Wakes in a row that checked a slot and got no answer from every check.
  let unanswered = 0;
  let running: Promise<ChainCheckSummary | null> | null = null;
  let timer: unknown = null;
  let started = false;
  let stopped = false;

  async function pass(): Promise<ChainCheckSummary | null> {
    const slot = chainCheckSlot(now());
    if (!Number.isFinite(slot.getTime()) || done === slot.getTime()) return null;
    const [main, logged] = await Promise.all([
      evidence.record(slot).catch((): Unavailable => ({ status: "unavailable", reason: "threw" })),
      logs === null
        ? Promise.resolve(null)
        : logs.check().catch((): Unavailable => ({ status: "unavailable", reason: "threw" })),
    ]);
    const summary: ChainCheckSummary = {
      slot: slot.toISOString(),
      evidence: main.status === "checked" && isCount(main.problems) ? main.problems : null,
      logChain: logged?.status === "checked" && isCount(logged.chain) ? logged.chain : null,
      logSeparation:
        logged?.status === "checked" && isCount(logged.separation) ? logged.separation : null,
      logsConfigured: logs !== null,
    };
    const answered =
      summary.evidence !== null &&
      (!summary.logsConfigured || (summary.logChain !== null && summary.logSeparation !== null));
    const broken = [summary.evidence, summary.logChain, summary.logSeparation].some(
      (n) => n !== null && n > 0,
    );
    // A broken chain is an alarm even when another check did not answer.
    if (broken) log("error", CHAIN_CHECK_ALARM_EVENT, { ...summary });
    else if (answered) log("info", CHAIN_CHECK_PASS_EVENT, { ...summary });
    if (!answered) {
      log("warn", CHAIN_CHECK_UNAVAILABLE_EVENT, { ...summary });
      unanswered += 1;
      if (unanswered % stallAfter === 0)
        log("error", CHAIN_CHECK_STALLED_EVENT, { ...summary, unanswered });
    } else {
      unanswered = 0;
      done = slot.getTime();
    }
    return summary;
  }

  function runPass(): Promise<ChainCheckSummary | null> {
    if (running === null) {
      if (stopped) return Promise.resolve(null);
      running = pass()
        .catch(() => null)
        .finally(() => {
          running = null;
        });
    }
    return running;
  }

  function schedule(ms: number): void {
    if (stopped) return;
    timer = timers.setTimeout(() => {
      timer = null;
      if (stopped) return;
      void runPass().then(() => schedule(intervalMs));
    }, ms);
  }

  return {
    runPass,
    start() {
      if (started || stopped) return;
      started = true;
      schedule(0);
    },
    async stop() {
      stopped = true;
      if (timer !== null) {
        timers.clearTimeout(timer);
        timer = null;
      }
      if (running !== null) await running;
    },
  };
}
