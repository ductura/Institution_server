import { describe, expect, expectTypeOf, it } from "vitest";
import * as area from "./index.ts";
import type { BackupService } from "./index.ts";

describe("server/backup public interface", () => {
  it("exports the empty routes and schemas, the scheduler and the database backup", () => {
    expect(Object.keys(area).sort()).toEqual([
      "AGE_IDENTITY_ENV",
      "AGE_RECIPIENT_ENV",
      "BACKUP_CHECK_MS",
      "BACKUP_ERROR_CODES",
      "BACKUP_MANIFEST_FILE",
      "BACKUP_MANIFEST_FORMAT",
      "BACKUP_ROUTES",
      "BACKUP_SCHEMAS",
      "BACKUP_SKIP_REASONS",
      "BackupError",
      "DEFAULT_RETENTION_DAYS",
      "MAX_RETENTION_DAYS",
      "RESTORE_CONFIRM_ENV",
      "ageEncryptor",
      "ageEncryptorFromEnv",
      "createBackupScheduler",
      "createDatabaseBackup",
      "isAgeRecipient",
      "readManifest",
      "restoreDatabaseBackup",
      "restoreTargetProblem",
    ]);
    expect(area.BACKUP_ROUTES).toEqual([]);
    expect(area.BACKUP_SCHEMAS).toEqual({});
  });

  it("has a service type without members", () => {
    expectTypeOf<keyof BackupService>().toEqualTypeOf<string>();
    expectTypeOf<BackupService[string]>().toEqualTypeOf<never>();
  });
});
