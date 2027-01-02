import { describe, expect, expectTypeOf, it } from "vitest";
import * as area from "./index.ts";
import type { BackupService } from "./index.ts";

describe("server/backup public interface", () => {
  it("exports the routes, the status schema, the scheduler and the database backup", () => {
    expect(Object.keys(area).sort()).toEqual([
      "AGE_IDENTITY_ENV",
      "AGE_RECIPIENT_ENV",
      "ATTACHMENT_DIRECTORY_ENV",
      "BACKUP_CHECK_MS",
      "BACKUP_ERROR_CODES",
      "BACKUP_MANIFEST_FILE",
      "BACKUP_MANIFEST_FORMAT",
      "BACKUP_ROUTES",
      "BACKUP_SCHEMAS",
      "BACKUP_SKIP_REASONS",
      "BACKUP_STATUS_FILE_ENV",
      "BackupError",
      "DEFAULT_RETENTION_DAYS",
      "DEFAULT_S3_PREFIX",
      "EMPTY_BACKUP_JOURNAL",
      "FILES_NAME",
      "FILES_PART_BYTES",
      "MAX_RETENTION_DAYS",
      "MAX_S3_OBJECT_BYTES",
      "OFFSITE_STATES",
      "RESTORE_CONFIRM_ENV",
      "S3OffsiteDestination",
      "S3_OFFSITE_ENV",
      "S3_RETENTION_OFF",
      "ageEncryptor",
      "ageEncryptorFromEnv",
      "backupStatusFile",
      "backupStatusFromEnv",
      "createBackupScheduler",
      "createBackupService",
      "createDatabaseBackup",
      "isAgeRecipient",
      "parseBackupJournal",
      "readManifest",
      "restoreDatabaseBackup",
      "restoreStoredFiles",
      "restoreTargetProblem",
      "s3OffsiteFromEnv",
      "uploadBackupSet",
      "withBackupFailure",
      "withBackupSuccess",
      "withRestoreProof",
    ]);
    expect(area.BACKUP_ROUTES).toEqual([]);
    expect(Object.keys(area.BACKUP_SCHEMAS)).toEqual(["status"]);
  });

  it("has a service with one member, the status", () => {
    expectTypeOf<keyof BackupService>().toEqualTypeOf<"status">();
  });
});
