// Public interface of scripts/operations/release-migrate (POG-MIGRACIJE, M11.2):
// the release migration with preflight, backup, migrate-locked and readiness.
export { runPsql, type PsqlResult, type PsqlTarget } from "./psql.ts";
export {
  DEFAULT_READY_TIMEOUT_S,
  READY_TIMEOUT_ENV,
  READY_URL_ENV,
  RELEASE_URL_ENV,
  RELEASE_LOCK_KEY,
  holdReleaseLock,
  main as releaseMigrateMain,
  runMigrateLocked,
  planRelease,
  readConfig,
  restoreCommand,
  runRelease,
  waitReady,
  type PreflightProblem,
  type ReleaseConfig,
  type ReleaseDeps,
  type ReleaseLock,
  type ReleasePlan,
} from "./release-migrate.ts";
