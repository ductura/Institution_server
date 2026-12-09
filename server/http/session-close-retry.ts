import { type LogEvent, logEvent } from "../log/index.ts";

/**
 * Closing a session again after a sign-out whose close failed (SIG-ODJAVA-SRV).
 * The sign-out itself still answers at once: the cookie is cleared and the
 * provider follows. The session row, though, stays open until a close reaches
 * the database, so it is tried again here, in this process, with a growing
 * pause, until it succeeds or the horizon passes.
 *
 * - Only a token of the session cookie's own format is kept; anything else
 *   never reached the database as a session, so there is nothing to close.
 * - The same token is kept once; a full queue drops the new token and says so.
 * - `false` from the close (already closed or expired) ends the token as done.
 * - Each failure, give-up and drop writes a fixed error event without the
 *   token or anything derived from it: the error stream is the alarm
 *   (docs/pogon/nadzor.md).
 * - Timers are unref'd: a pending retry never holds the process open. A restart
 *   loses the queue; the session then ends when it expires.
 */

/** Pauses before each retry, about 8 h 43 min in all (at most 10 h 27 min with jitter): under the 12 h of the sign-out mark. */
export const CLOSE_RETRY_DELAYS_MS: readonly number[] = [
  5_000,
  30_000,
  120_000,
  600_000,
  1_800_000,
  ...Array.from({ length: 8 }, () => 3_600_000),
];
export const CLOSE_RETRY_MAX_PENDING = 1_000;
/** A pause is moved by up to this share either way, so retries do not land together. */
export const CLOSE_RETRY_JITTER = 0.2;

const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/u;

type Timer = { unref?: () => unknown };

export type CloseRetryOptions = {
  readonly close: (token: string) => Promise<boolean>;
  readonly log?: LogEvent;
  readonly delaysMs?: readonly number[];
  readonly maxPending?: number;
  readonly setTimer?: (fn: () => void, ms: number) => Timer;
  readonly random?: () => number;
};

export type CloseRetry = {
  /** Keeps `token` for another close; true when it was queued now. Never throws. */
  schedule(token: string): boolean;
  /** Tokens waiting for a retry. */
  pending(): number;
};

export function createCloseRetry(options: CloseRetryOptions): CloseRetry {
  const {
    close,
    log = logEvent,
    delaysMs = CLOSE_RETRY_DELAYS_MS,
    maxPending = CLOSE_RETRY_MAX_PENDING,
    setTimer = (fn, ms) => setTimeout(fn, ms),
    random = Math.random,
  } = options;
  const waiting = new Set<string>();

  // Sets the timer of `attempt`; a timer that cannot be set ends the token with an error event.
  const wait = (token: string, attempt: number): boolean => {
    try {
      const base = delaysMs[attempt - 1] ?? 0;
      const ms = Math.max(0, Math.round(base * (1 + CLOSE_RETRY_JITTER * (2 * random() - 1))));
      setTimer(() => void run(token, attempt), ms).unref?.();
      return true;
    } catch {
      waiting.delete(token);
      log("error", "session_close_abandoned", { attempts: attempt - 1 });
      return false;
    }
  };

  const run = async (token: string, attempt: number) => {
    try {
      await close(token);
      waiting.delete(token);
      log("info", "session_close_retry_done", { attempt });
    } catch {
      if (attempt >= delaysMs.length) {
        waiting.delete(token);
        log("error", "session_close_abandoned", { attempts: attempt });
        return;
      }
      wait(token, attempt + 1);
    }
  };

  return {
    schedule(token) {
      try {
        if (!TOKEN_FORMAT.test(token) || waiting.has(token) || delaysMs.length === 0) return false;
        if (waiting.size >= maxPending) {
          log("error", "session_close_retry_dropped", { pending: waiting.size });
          return false;
        }
        waiting.add(token);
        return wait(token, 1);
      } catch {
        return false;
      }
    },
    pending: () => waiting.size,
  };
}
