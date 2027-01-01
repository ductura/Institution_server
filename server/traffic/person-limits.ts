// How often and how much at once one person, and the whole process, may ask
// for one kind of heavy work. Counts live in memory (one process), under the
// opaque key the caller gives, and a person's entry goes away once its window
// is over and nothing runs.

export type PersonLimitOptions = {
  readonly windowMs: number;
  /** The most requests of one person in a window. */
  readonly perWindow: number;
  /** The most requests of one person at the same time. */
  readonly atOnce: number;
  /** The wait named when only a running request stands in the way. */
  readonly busyRetrySeconds: number;
  /** The most work at the same time, of all people together. */
  readonly runningMax: number;
};

export type PersonPlace =
  | { readonly ok: true; readonly leave: () => void }
  | { readonly ok: false; readonly retryAfter: number };

export type PersonLimits = {
  /** A place of one person for one request; `leave` gives it back, once. */
  enter(person: string): PersonPlace;
  /** A place at the work itself; null when all are taken. */
  start(): (() => void) | null;
};

type Person = { until: number; sent: number; running: number };

function once(run: () => void): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    run();
  };
}

export function createPersonLimits(
  { windowMs, perWindow, atOnce, busyRetrySeconds, runningMax }: PersonLimitOptions,
  now: () => number = () => performance.now(),
): PersonLimits {
  const people = new Map<string, Person>();
  let running = 0;
  return {
    enter(key) {
      const at = now();
      for (const [other, { until, running: active }] of people) {
        if (until <= at && active === 0) people.delete(other);
      }
      let person = people.get(key);
      if (person === undefined) {
        people.set(key, (person = { until: at + windowMs, sent: 0, running: 0 }));
      } else if (person.until <= at) {
        person.until = at + windowMs;
        person.sent = 0;
      }
      if (person.sent >= perWindow) {
        return { ok: false, retryAfter: Math.max(1, Math.ceil((person.until - at) / 1000)) };
      }
      if (person.running >= atOnce) return { ok: false, retryAfter: busyRetrySeconds };
      const held = person;
      held.sent += 1;
      held.running += 1;
      return { ok: true, leave: once(() => void (held.running -= 1)) };
    },
    start() {
      if (running >= runningMax) return null;
      running += 1;
      return once(() => void (running -= 1));
    },
  };
}
