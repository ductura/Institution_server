// SRV-PUSH: the worker process's sender of Web Push. A pass makes the due deadline reminders of
// subscribed accounts (their push is queued by the database with the notification), claims the
// next due deliveries and sends each to its push service: the payload is the category and the id
// of the notification only (no text, no name, no work), encrypted for the browser (RFC 8291,
// aes128gcm) and signed with the server's VAPID key (RFC 8292). The answer of the push service is
// recorded: sent, retry (a 429, a 5xx or no answer), gone (404 or 410: the subscription is
// dropped) or failed.
//
// Off while the push configuration is off (the switch PUSH_ENABLED, the VAPID keys): then no
// pass reads the queue, and `worker.push.not_configured` is logged once on start. The push of
// one delivery (encryption, signature, network call) is injected by the composition
// (server/http/push createPushDeliver, through server/http/worker-composition.ts); the worker
// only runs the queue and never reads the environment. Logs carry counts and closed codes only,
// never an endpoint or a key.
import type { PushDelivery, PushOutcome, PushQueue } from "../../database/index.ts";
import type { LogEvent } from "../../log/index.ts";

export const PUSH_RUN_EVENT = "worker.push.run";
export const PUSH_FAILED_EVENT = "worker.push.failed";
export const PUSH_NOT_CONFIGURED_EVENT = "worker.push.not_configured";
export const DEFAULT_PUSH_INTERVAL_MS = 60_000;
export const DEFAULT_PUSH_BATCH = 20;
/** The push of one claimed delivery: what the push service answered, as an outcome. Never throws. */
export type PushDeliver = (delivery: PushDelivery) => Promise<PushOutcome>;

export type PushTimers = {
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

export type PushWorkerDeps = {
  readonly queue: PushQueue;
  /** The push of one delivery; null while push is off. */
  readonly deliver: PushDeliver | null;
  readonly log: LogEvent;
  readonly timers?: PushTimers;
  readonly intervalMs?: number;
  readonly batch?: number;
};

/** What one pass did, in counts. */
export type PushRun = {
  readonly reminders: number;
  readonly sent: number;
  readonly retry: number;
  readonly gone: number;
  readonly failed: number;
};

export type PushWorker = {
  readonly enabled: boolean;
  /** One pass; null while off or stopped. */
  runPass(): Promise<PushRun | null>;
  start(): void;
  stop(): Promise<void>;
};

const DEFAULT_TIMERS: PushTimers = {
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export function createPushWorker(deps: PushWorkerDeps): PushWorker {
  const { queue, deliver, log } = deps;
  const timers = deps.timers ?? DEFAULT_TIMERS;
  const intervalMs = deps.intervalMs ?? DEFAULT_PUSH_INTERVAL_MS;
  const batch = deps.batch ?? DEFAULT_PUSH_BATCH;
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1_000)
    throw new TypeError("pushWorker: invalid interval");
  if (!Number.isSafeInteger(batch) || batch < 1 || batch > 100)
    throw new TypeError("pushWorker: invalid batch");

  let stopped = false;
  let started = false;
  let timer: unknown;
  let running: Promise<unknown> = Promise.resolve();

  async function pass(push: PushDeliver): Promise<PushRun> {
    const counts = { reminders: 0, sent: 0, retry: 0, gone: 0, failed: 0 };
    counts.reminders = await queue.deadlineReminders();
    // One claim per push, right before it is sent: a subscription withdrawn or passed to another
    // account, a switch turned off or a kind muted while an earlier push was on its way is seen
    // by the database (the claim expires what is no longer wanted), not sent from memory.
    for (let sent = 0; sent < batch && !stopped; sent += 1) {
      const [delivery] = await queue.claim(1);
      if (delivery === undefined) break;
      let outcome: PushOutcome;
      try {
        outcome = await push(delivery);
      } catch {
        outcome = "retry";
      }
      await queue.record(delivery.deliveryId, outcome);
      counts[outcome] += 1;
    }
    return counts;
  }

  async function runPass(): Promise<PushRun | null> {
    if (deliver === null || stopped) return null;
    try {
      const run = await pass(deliver);
      if (run.reminders + run.sent + run.retry + run.gone + run.failed > 0)
        log("info", PUSH_RUN_EVENT, { ...run });
      return run;
    } catch {
      // The queue keeps the leased rows; the next pass takes them again.
      log("warn", PUSH_FAILED_EVENT, { code: "pass_threw" });
      return null;
    }
  }

  function schedule(): void {
    if (stopped) return;
    timer = timers.setTimeout(() => {
      running = runPass().finally(schedule);
    }, intervalMs);
  }

  return {
    enabled: deliver !== null,
    runPass,
    start() {
      if (started || stopped) return;
      started = true;
      if (deliver === null) {
        log("info", PUSH_NOT_CONFIGURED_EVENT, {});
        return;
      }
      running = runPass().finally(schedule);
    },
    async stop() {
      stopped = true;
      if (timer !== undefined) timers.clearTimeout(timer);
      await running.catch(() => undefined);
    },
  };
}
