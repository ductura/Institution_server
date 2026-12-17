// PIL-PRIJAVA-PROBLEMA-SRV: the worker process's runner of the retention
// jobs (the first is purge_problem_reports of server/support). The worker's
// composition registers each job with the job's own register function, over
// the retention login's port; this worker runs what was registered.
//
// A job names its period (`everyMs`) and gets the start of its current slot
// (a multiple of the period since the epoch, so midnight UTC for a day): the
// job derives its cut from the slot, never from the clock, so a second run of
// one slot changes nothing more. The worker wakes every `intervalMs`; a slot
// is done once its job answered a count, so a job that failed is tried again
// on the next wake. A job whose mode is not "execute" only counts (dry run).
//
// One log line per run, counts and closed codes only, never a row:
// `worker.retention.run` (info) with the job, mode, slot and count;
// `worker.retention.failed` (warn) with a closed code; after `stallAfter`
// failed wakes in a row of one job, and again after every further
// `stallAfter`, `worker.retention.stalled` at level error. Jobs that cannot
// run because the retention login is not configured are named once on start
// in `worker.retention.not_configured` (warn).
import type { LogEvent } from "../../log/index.ts";

export const RETENTION_RUN_EVENT = "worker.retention.run";
export const RETENTION_FAILED_EVENT = "worker.retention.failed";
export const RETENTION_STALLED_EVENT = "worker.retention.stalled";
export const RETENTION_NOT_CONFIGURED_EVENT = "worker.retention.not_configured";

export const DEFAULT_RETENTION_INTERVAL_MS = 3_600_000;
export const MAX_RETENTION_INTERVAL_MS = 6 * 3_600_000;
export const DEFAULT_RETENTION_STALL_AFTER = 24;
export const MAX_RETENTION_STALL_AFTER = 1000;

/** The shape of a scheduled retention job (server/support PurgeProblemReportsJob). */
export type RetentionJob = {
  readonly name: string;
  readonly mode: "execute" | "dry-run";
  readonly everyMs: number;
  readonly candidates: (slot: Date, signal: AbortSignal) => Promise<number>;
  readonly execute: (slot: Date, signal: AbortSignal) => Promise<number>;
};

export type RetentionTimers = {
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

export type RetentionWorkerDeps = {
  /** The registered jobs, in order. */
  jobs: readonly RetentionJob[];
  /** Jobs left out because the retention login is not configured; named once on start. */
  notConfigured?: readonly string[];
  log: LogEvent;
  now?: () => Date;
  timers?: RetentionTimers;
  intervalMs?: number;
  stallAfter?: number;
  /**
   * The prefix of the four log events (`<prefix>.run`, `.failed`, `.stalled`,
   * `.not_configured`); absent is `worker.retention`. Another runner of
   * scheduled jobs (the nightly chain check, SRV-DNEVNIK-WORKER-PRAVA) names
   * its own lines with it.
   */
  eventPrefix?: string;
};

/** The default prefix of the runner's log events. */
export const RETENTION_EVENT_PREFIX = "worker.retention";
const EVENT_PREFIX = /^worker\.[a-z][a-z0-9_]{0,39}$/u;

/** What one job did in a pass: a count, or a closed code. */
export type RetentionRun = {
  readonly job: string;
  readonly mode: "execute" | "dry-run";
  /** The start of the slot (ISO 8601). */
  readonly slot: string;
  readonly count: number | null;
  readonly code: string | null;
};

export type RetentionWorker = {
  /** The jobs this worker runs, by name. */
  readonly jobs: readonly string[];
  /** Runs every job whose current slot is not done; null when stopped. */
  runPass(): Promise<readonly RetentionRun[] | null>;
  start(): void;
  stop(): Promise<void>;
};

const NAME = /^[a-z][a-z0-9_]{0,39}$/u;
const CODE = /^[a-z][a-z0-9_]{0,39}$/u;
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const DEFAULT_TIMERS: RetentionTimers = {
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** The start of the slot of a job with period `everyMs` that holds `at`. */
export function retentionSlot(at: Date, everyMs: number): Date {
  return new Date(Math.floor(at.getTime() / everyMs) * everyMs);
}

function codeOf(thrown: unknown): string {
  try {
    const code: unknown =
      thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
    return typeof code === "string" && CODE.test(code) ? code : "job_threw";
  } catch {
    return "job_threw";
  }
}

function checkedJob(job: RetentionJob): RetentionJob {
  if (
    typeof job?.name !== "string" ||
    !NAME.test(job.name) ||
    typeof job.execute !== "function" ||
    typeof job.candidates !== "function" ||
    !Number.isSafeInteger(job.everyMs) ||
    job.everyMs < 60_000
  )
    throw new TypeError("retentionWorker: invalid job");
  return Object.freeze({
    name: job.name,
    mode: job.mode === "execute" ? "execute" : "dry-run",
    everyMs: job.everyMs,
    candidates: job.candidates,
    execute: job.execute,
  });
}

export function createRetentionWorker(deps: RetentionWorkerDeps): RetentionWorker {
  const { log } = deps;
  if (typeof log !== "function") throw new TypeError("retentionWorker: log is required");
  const jobs = (deps.jobs ?? []).map(checkedJob);
  if (new Set(jobs.map((job) => job.name)).size !== jobs.length)
    throw new TypeError("retentionWorker: a job is registered twice");
  const notConfigured = [...(deps.notConfigured ?? [])].filter((name) => NAME.test(name));
  const intervalMs = deps.intervalMs ?? DEFAULT_RETENTION_INTERVAL_MS;
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1 || intervalMs > MAX_RETENTION_INTERVAL_MS)
    throw new RangeError("retentionWorker: invalid interval");
  const stallAfter = deps.stallAfter ?? DEFAULT_RETENTION_STALL_AFTER;
  if (!Number.isSafeInteger(stallAfter) || stallAfter < 1 || stallAfter > MAX_RETENTION_STALL_AFTER)
    throw new RangeError("retentionWorker: invalid stallAfter");
  const now = deps.now ?? (() => new Date());
  const timers = deps.timers ?? DEFAULT_TIMERS;
  const prefix = deps.eventPrefix ?? RETENTION_EVENT_PREFIX;
  if (typeof prefix !== "string" || !EVENT_PREFIX.test(prefix))
    throw new TypeError("retentionWorker: invalid eventPrefix");
  const runEvent = `${prefix}.run`;
  const failedEvent = `${prefix}.failed`;
  const stalledEvent = `${prefix}.stalled`;
  const notConfiguredEvent = `${prefix}.not_configured`;

  const done = new Map<string, number>();
  const failures = new Map<string, number>();
  const abort = new AbortController();
  let running: Promise<readonly RetentionRun[] | null> | null = null;
  let timer: unknown = null;
  let started = false;
  let stopped = false;

  async function runJob(job: RetentionJob): Promise<RetentionRun | null> {
    const slot = retentionSlot(now(), job.everyMs);
    if (!Number.isFinite(slot.getTime()) || done.get(job.name) === slot.getTime()) return null;
    const base = { job: job.name, mode: job.mode, slot: slot.toISOString() };
    let count: number | null = null;
    let code: string | null = null;
    try {
      const answer = await (job.mode === "execute" ? job.execute : job.candidates)(
        slot,
        abort.signal,
      );
      if (isCount(answer)) count = answer;
      else code = "invalid_count";
    } catch (thrown) {
      code = codeOf(thrown);
    }
    if (count !== null) {
      done.set(job.name, slot.getTime());
      failures.set(job.name, 0);
      log("info", runEvent, { ...base, count });
    } else {
      const failed = (failures.get(job.name) ?? 0) + 1;
      failures.set(job.name, failed);
      log("warn", failedEvent, { ...base, code });
      if (failed % stallAfter === 0) log("error", stalledEvent, { ...base, code, failed });
    }
    return { ...base, count, code };
  }

  async function pass(): Promise<readonly RetentionRun[]> {
    const runs: RetentionRun[] = [];
    // One job after the other: the retention login has one connection.
    for (const job of jobs) {
      if (stopped) break;
      const run = await runJob(job);
      if (run !== null) runs.push(run);
    }
    return runs;
  }

  function runPass(): Promise<readonly RetentionRun[] | null> {
    if (running === null) {
      if (stopped) return Promise.resolve(null);
      running = pass()
        .catch(() => [])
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
    jobs: Object.freeze(jobs.map((job) => job.name)),
    runPass,
    start() {
      if (started || stopped) return;
      started = true;
      if (notConfigured.length > 0) log("warn", notConfiguredEvent, { jobs: notConfigured });
      schedule(0);
    },
    async stop() {
      stopped = true;
      abort.abort();
      if (timer !== null) {
        timers.clearTimeout(timer);
        timer = null;
      }
      if (running !== null) await running;
    },
  };
}
