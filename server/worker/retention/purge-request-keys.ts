// ARH-C1: the retention job that removes a request key 24 hours after it was taken. Once an hour it
// calls app.purge_request_keys (migration 20261227290000), which only the retention role may
// execute. The cut is the slot's start minus the 24 hours, never the clock at the time the job
// runs. An expired key that is still stored is new for the write functions, so a late run changes
// no answer.
import type { RetentionJob } from "./retention-worker.ts";

/** The retention port: app.purge_request_keys under the retention role. */
export type RequestKeysPort = {
  purge(before: Date): Promise<number>;
  count(before: Date): Promise<number>;
};

export const PURGE_REQUEST_KEYS_JOB = "purge_request_keys";
/** How long a key is kept; institution.request_key_retention() holds the same. */
export const REQUEST_KEY_RETENTION_HOURS = 24;
export const PURGE_REQUEST_KEYS_EVERY_MS = 3_600_000;

/** The cut for the slot that starts at `slot`: keys taken before it go. */
export function requestKeysCut(slot: Date): Date {
  return new Date(slot.getTime() - REQUEST_KEY_RETENTION_HOURS * 3_600_000);
}

export function purgeRequestKeysJob(port: RequestKeysPort): RetentionJob {
  return Object.freeze({
    name: PURGE_REQUEST_KEYS_JOB,
    mode: "execute",
    everyMs: PURGE_REQUEST_KEYS_EVERY_MS,
    candidates: (slot: Date) => port.count(requestKeysCut(slot)),
    execute: (slot: Date) => port.purge(requestKeysCut(slot)),
  });
}
