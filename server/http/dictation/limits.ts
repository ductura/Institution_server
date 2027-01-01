// How much one person and the whole process may send to recognition.
import { DICTATION_AT_ONCE, DICTATION_PER_MINUTE } from "../../contracts/index.ts";
import { createPersonLimits, type PersonLimits } from "../../traffic/index.ts";

/** The wait named when only a running piece stands in the way. */
export const DICTATION_BUSY_RETRY_SECONDS = 2;
/** The most pieces recognised at the same time, of all people together. */
export const DICTATION_RUNNING_MAX = 8;

export type DictationLimits = PersonLimits;

export function createDictationLimits(now?: () => number): DictationLimits {
  return createPersonLimits(
    {
      windowMs: 60_000,
      perWindow: DICTATION_PER_MINUTE,
      atOnce: DICTATION_AT_ONCE,
      busyRetrySeconds: DICTATION_BUSY_RETRY_SECONDS,
      runningMax: DICTATION_RUNNING_MAX,
    },
    now,
  );
}
