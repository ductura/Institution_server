// Public interface of server/worker/daily-root (EVID-DNEVNI-ZIG): the worker
// that runs the daily checkpoint job and watches for a missing time stamp.
export {
  createDailyRootWorker,
  DAILY_ROOT_ANCHOR_ALARM_EVENT,
  DAILY_ROOT_FAILED_EVENT,
  DAILY_ROOT_NOT_CONFIGURED_EVENT,
  DAILY_ROOT_OVERDUE_EVENT,
  DAILY_ROOT_OVERDUE_MS,
  DAILY_ROOT_OVERDUE_UNKNOWN_EVENT,
  DAILY_ROOT_PASS_EVENT,
  DAILY_ROOT_TIME_STAMP_ALARM_EVENT,
  DEFAULT_DAILY_ROOT_WORKER_CONFIG,
  MAX_DAILY_ROOT_INTERVAL_MS,
  type DailyRootPassSummary,
  type DailyRootWorker,
  type DailyRootWorkerConfig,
  type DailyRootWorkerDeps,
  type DailyRootWorkerTimers,
} from "./daily-root-worker.ts";
