// ARH-C1: the worker process's call of app.purge_request_keys (migration 20261227290000) over the
// retention login. The database refuses a cut inside the 24 hours a key is kept.
import {
  createRetentionPort,
  type ProblemReportRetention,
  type RetentionPool,
} from "./problem-report-retention.ts";

export const PURGE_REQUEST_KEYS_SQL = "SELECT app.purge_request_keys($1::timestamptz) AS deleted";

/** `purge(before)` deletes the keys taken before `before`; `count(before)` only counts them. */
export function createRequestKeyRetention(pool: RetentionPool): ProblemReportRetention {
  return createRetentionPort(pool, PURGE_REQUEST_KEYS_SQL);
}
