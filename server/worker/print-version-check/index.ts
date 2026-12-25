// LEKTA-INACICA-ISPISA (DAN-1684, attack plan Ductus#2102, condition 1): once a night the worker
// counts the submissions whose click named a print version that is none (recorded as 0). They are
// never printed under another version, so an operator has to know. One log line at level error with
// the number, never a work or a person. The window is the seven days before the slot, so a night
// the worker did not run loses nothing.
import type { UnknownPrintVersionsCount } from "../../database/index.ts";
import type { LogEvent } from "../../log/index.ts";
import { createRetentionWorker, type RetentionWorker } from "../retention/index.ts";

export const PRINT_VERSION_CHECK_JOB = "unknown_print_versions";
export const PRINT_VERSION_CHECK_EVENT_PREFIX = "worker.print_version_check";
export const PRINT_VERSION_ALARM_EVENT = `${PRINT_VERSION_CHECK_EVENT_PREFIX}.alarm`;

const DAY_MS = 86_400_000;
const WINDOW_DAYS = 7;

export function createPrintVersionCheckWorker(deps: {
  readonly countUnknown: UnknownPrintVersionsCount;
  readonly log: LogEvent;
  readonly now?: () => Date;
}): RetentionWorker {
  const { countUnknown, log, now } = deps;
  const check = async (slot: Date): Promise<number> => {
    // A failed read is a failed run, tried again on the next wake.
    const count = await countUnknown(new Date(slot.getTime() - WINDOW_DAYS * DAY_MS), slot);
    if (count > 0) log("error", PRINT_VERSION_ALARM_EVENT, { count, days: WINDOW_DAYS });
    return count;
  };
  return createRetentionWorker({
    jobs: [
      {
        name: PRINT_VERSION_CHECK_JOB,
        mode: "dry-run",
        everyMs: DAY_MS,
        candidates: check,
        execute: check,
      },
    ],
    log,
    ...(now === undefined ? {} : { now }),
    eventPrefix: PRINT_VERSION_CHECK_EVENT_PREFIX,
  });
}
