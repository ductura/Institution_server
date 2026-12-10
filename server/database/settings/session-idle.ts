import { createHash } from "node:crypto";

import type { WithActor } from "../index.ts";

// MAIN-FIX-ISTEK (Ductus#2063 c.7256306678): the idle limit of the session
// behind a token, for createIdleTracker (server/identity). One withActor
// transaction and one statement: settings.session_idle_minutes() gives the
// network_security value of network.session_idle_minutes to any live session,
// or NULL when it is not stored or not an integer. The range is checked by the
// tracker (idleLimitMinutes); any failure here is null, so the default of 30
// minutes applies.
const READ_SQL = "SELECT settings.session_idle_minutes() AS minutes";

/** How long a read value is reused for the same token. */
export const IDLE_MINUTES_CACHE_MS = 60_000;
/** Tokens cached at most; past it the oldest reads go first. */
export const IDLE_MINUTES_CACHE_CAPACITY = 100_000;

type Cached = { readonly at: number; readonly minutes: number | null };

const keyOf = (token: string): string => createHash("sha256").update(token).digest("base64url");

/** The one row's integer, or null; throws what withActor throws. */
async function readIdleMinutes(withActor: WithActor, token: string): Promise<number | null> {
  return withActor(token, async (tx) => {
    const { rows } = await tx.query<{ minutes: unknown }>(READ_SQL);
    if (rows.length !== 1) throw new Error("session idle minutes: not exactly one row");
    const { minutes } = rows[0]!;
    if (minutes === null) return null;
    if (typeof minutes !== "number" || !Number.isInteger(minutes)) {
      throw new Error("session idle minutes: not an integer");
    }
    return minutes;
  });
}

/**
 * The reader of idle limits with its cache: called with a token it gives the
 * limit; clear() empties the cache and gives how many entries it held, so the
 * next request of every session reads again (MI-ALATI-SRV, cache_clear).
 */
export type IdleMinutesFor = ((token: string) => Promise<number | null>) & {
  clear(): number;
};

/**
 * idleMinutesFor(token) over `withActor`: the stored limit, null when none is
 * stored, and null on any failure (no session, a database error, a malformed
 * row). A successful read is reused for `ttlMs` per token (the key is the
 * SHA-256 of the token, never the token); a failure is not kept, so the next
 * request reads again. `now` is a monotonic clock in milliseconds.
 */
export function createIdleMinutesFor(
  withActor: WithActor,
  options: {
    readonly ttlMs?: number;
    readonly now?: () => number;
    readonly capacity?: number;
  } = {},
): IdleMinutesFor {
  const ttlMs = options.ttlMs ?? IDLE_MINUTES_CACHE_MS;
  const now = options.now ?? (() => performance.now());
  const capacity = options.capacity ?? IDLE_MINUTES_CACHE_CAPACITY;
  if (!Number.isInteger(capacity) || capacity < 1) throw new Error("capacity must be at least 1");
  // Insertion order is read order: a fresh read moves an entry to the end.
  const cache = new Map<string, Cached>();

  async function idleMinutesFor(token: string): Promise<number | null> {
    const key = keyOf(token);
    const at = now();
    const hit = cache.get(key);
    if (hit !== undefined && at - hit.at < ttlMs) return hit.minutes;
    let minutes: number | null;
    try {
      minutes = await readIdleMinutes(withActor, token);
    } catch {
      cache.delete(key);
      return null;
    }
    cache.delete(key);
    cache.set(key, { at, minutes });
    for (const [old, entry] of cache) {
      if (cache.size <= capacity && at - entry.at < ttlMs) break;
      cache.delete(old);
    }
    return minutes;
  }
  return Object.assign(idleMinutesFor, {
    clear(): number {
      const entries = cache.size;
      cache.clear();
      return entries;
    },
  });
}
