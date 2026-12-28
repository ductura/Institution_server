// How many reads of team changes hold a database connection at once (IP-6).
// Every open editor of a team asks again and again, and all routes share one
// pool, so without a bound a burst of these reads takes every connection and a
// save waits for one. Here at most a fixed share of the pool reads; the rest
// wait in order for a short time and are then refused with 503. A refused read
// costs nothing, the next one asks from the same revision; a save never comes
// here. Measured in docs/nalazi/ip-6-dohvat-promjena.md.
import { APP_CONNECTION_TIMEOUT_MS, POOLS } from "../database/index.ts";

/** Of a pool of `poolSize` connections, how many may read team changes: two fifths, at least one. */
export function teamChangesPlaces(poolSize: number): number {
  return Math.max(1, Math.floor((poolSize * 2) / 5));
}

/** Reads of team changes that hold a connection at once, over the pool of the web process. */
export const TEAM_CHANGES_PLACES = teamChangesPlaces(POOLS.main.max);
/** Longest wait for a place: shorter than the wait for a connection, so the refusal comes first. */
export const TEAM_CHANGES_WAIT_MS = Math.floor((APP_CONNECTION_TIMEOUT_MS * 2) / 5);
/** Requests that may wait at once; one more is refused straight away. */
export const TEAM_CHANGES_WAITING = 512;

/** No place: `busy` is answered 503, `left` has nobody to answer. Neither reached the database. */
export class TeamChangesGateError extends Error {
  override readonly name = "TeamChangesGateError";
  readonly reason: "busy" | "left";
  constructor(reason: "busy" | "left") {
    super(`no place for a read of team changes: ${reason}`);
    this.reason = reason;
  }
}

export type TeamChangesGate = {
  /** Runs `read` once it has a place. The place is free again when `read` settles, either way. */
  run<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T>;
};

export function createTeamChangesGate(
  places = TEAM_CHANGES_PLACES,
  waitMs = TEAM_CHANGES_WAIT_MS,
  waiting = TEAM_CHANGES_WAITING,
): TeamChangesGate {
  let running = 0;
  // In the order of arrival; an entry leaves when it gets a place, its time runs out or its client goes.
  const queue = new Set<() => void>();

  function place(signal: AbortSignal): Promise<void> {
    if (running < places) {
      running++;
      return Promise.resolve();
    }
    if (queue.size >= waiting) return Promise.reject(new TeamChangesGateError("busy"));
    return new Promise((resolve, reject) => {
      const leave = () => {
        queue.delete(enter);
        clearTimeout(timer);
        signal.removeEventListener("abort", left);
      };
      const enter = () => {
        leave();
        resolve();
      };
      const left = () => {
        leave();
        reject(new TeamChangesGateError("left"));
      };
      const timer = setTimeout(() => {
        leave();
        reject(new TeamChangesGateError("busy"));
      }, waitMs);
      signal.addEventListener("abort", left);
      queue.add(enter);
    });
  }

  return {
    async run(signal, read) {
      if (signal.aborted) throw new TeamChangesGateError("left");
      await place(signal);
      try {
        // The client may have left between getting the place and this line.
        if (signal.aborted) throw new TeamChangesGateError("left");
        return await read();
      } finally {
        // The place passes straight to the first that waits.
        const [next] = queue;
        if (next === undefined) running--;
        else next();
      }
    },
  };
}
