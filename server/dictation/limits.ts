// How much one person and the whole process may send to recognition. Counts
// live in memory (one process), under the opaque key the caller gives, and
// a person's entry goes away once its minute is over and nothing runs.
import { DICTATION_AT_ONCE, DICTATION_PER_MINUTE } from "../contracts/index.ts";

const WINDOW_MS = 60_000;
/** The wait named when only a running piece stands in the way. */
export const DICTATION_BUSY_RETRY_SECONDS = 2;
/** The most pieces recognised at the same time, of all people together. */
export const DICTATION_RUNNING_MAX = 8;

type Person = { until: number; sent: number; running: number };
export type DictationPlace =
  | { readonly ok: true; readonly leave: () => void }
  | { readonly ok: false; readonly retryAfter: number };

export type DictationLimits = {
  /** A place of one person for one piece; `leave` gives it back, once. */
  enter(person: string): DictationPlace;
  /** A place at the recognition process; null when all are taken. */
  start(): (() => void) | null;
};

function once(run: () => void): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    run();
  };
}

export function createDictationLimits(now: () => number = () => performance.now()) {
  const people = new Map<string, Person>();
  let running = 0;
  const limits: DictationLimits = {
    enter(key) {
      const at = now();
      for (const [other, { until, running: active }] of people) {
        if (until <= at && active === 0) people.delete(other);
      }
      let person = people.get(key);
      if (person === undefined) {
        people.set(key, (person = { until: at + WINDOW_MS, sent: 0, running: 0 }));
      } else if (person.until <= at) {
        person.until = at + WINDOW_MS;
        person.sent = 0;
      }
      if (person.sent >= DICTATION_PER_MINUTE) {
        return { ok: false, retryAfter: Math.max(1, Math.ceil((person.until - at) / 1000)) };
      }
      if (person.running >= DICTATION_AT_ONCE) {
        return { ok: false, retryAfter: DICTATION_BUSY_RETRY_SECONDS };
      }
      const held = person;
      held.sent += 1;
      held.running += 1;
      return { ok: true, leave: once(() => void (held.running -= 1)) };
    },
    start() {
      if (running >= DICTATION_RUNNING_MAX) return null;
      running += 1;
      return once(() => void (running -= 1));
    },
  };
  return limits;
}
