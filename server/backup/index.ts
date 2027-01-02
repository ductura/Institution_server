// Public interface of server/backup; other areas import only this file.
export { BACKUP_ROUTES } from "./routes.ts";
export { BACKUP_SCHEMAS } from "./schemas.ts";
export { createBackupService, type BackupService, type BackupStatusResult } from "./service.ts";
export {
  BACKUP_STATUS_FILE_ENV,
  EMPTY_BACKUP_JOURNAL,
  OFFSITE_STATES,
  backupStatusFile,
  backupStatusFromEnv,
  parseBackupJournal,
  withBackupFailure,
  withBackupSuccess,
  withRestoreProof,
  type BackupStatusJournal,
  type BackupStatusSource,
  type OffsiteState,
} from "./status.ts";
export {
  BACKUP_CHECK_MS,
  BACKUP_SKIP_REASONS,
  createBackupScheduler,
  type BackupScheduler,
  type BackupSchedulerOptions,
  type BackupSkipReason,
} from "./scheduler.ts";
export {
  AGE_IDENTITY_ENV,
  AGE_RECIPIENT_ENV,
  BACKUP_ERROR_CODES,
  BackupError,
  ageEncryptor,
  ageEncryptorFromEnv,
  isAgeRecipient,
  type BackupErrorCode,
  type Encryptor,
  type Launch,
  type LaunchedProcess,
  type ProcessEnv,
} from "./age-encryptor.ts";
export {
  BACKUP_MANIFEST_FILE,
  BACKUP_MANIFEST_FORMAT,
  DEFAULT_RETENTION_DAYS,
  MAX_RETENTION_DAYS,
  createDatabaseBackup,
  type BackupDatabase,
  type BackupManifest,
  type CreateBackupOptions,
  type CreateBackupResult,
  type ManifestEntry,
} from "./create-database-backup.ts";
export {
  ATTACHMENT_DIRECTORY_ENV,
  FILES_NAME,
  FILES_PART_BYTES,
  restoreStoredFiles,
  type FilesEntry,
  type FilesPart,
} from "./stored-files.ts";
export {
  RESTORE_CONFIRM_ENV,
  readManifest,
  restoreDatabaseBackup,
  restoreTargetProblem,
  type RemoteRestore,
  type RestoreOptions,
  type RestoreResult,
} from "./restore-database-backup.ts";
export {
  DEFAULT_S3_PREFIX,
  MAX_S3_OBJECT_BYTES,
  S3_OFFSITE_ENV,
  S3_RETENTION_OFF,
  S3OffsiteDestination,
  s3OffsiteFromEnv,
  uploadBackupSet,
  type S3Fetch,
  type S3OffsiteConfig,
  type UploadBackupSetOptions,
  type UploadBackupSetResult,
} from "./s3-offsite.ts";
