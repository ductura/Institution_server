// Public interface of scripts/operations/backup (POG-BACKUP): the commands
// and the process launcher the database test uses with a real PostgreSQL.
export {
  BACKUP_DIR_ENV,
  PG_BIN_DIR_ENV,
  REQUIRE_OFFSITE_ARG,
  RETENTION_ENV,
  backupEncryptor,
  main as backupMain,
  parseAgeRecipients,
  urlEnvOf,
} from "./backup.ts";
export { RESTORE_FILES_ENV, RESTORE_URL_ENV, main as restoreMain } from "./restore.ts";
export { compareRestored, main as trialMain } from "./trial.ts";
export { main as uploadMain } from "./upload.ts";
export { processLaunch, splitPassword } from "./launch.ts";
