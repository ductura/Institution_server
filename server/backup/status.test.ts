import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createBackupService } from "./service.ts";
import {
  BACKUP_STATUS_FILE_ENV,
  EMPTY_BACKUP_JOURNAL,
  backupStatusFile,
  backupStatusFromEnv,
  parseBackupJournal,
  withBackupFailure,
  withBackupSuccess,
  withRestoreProof,
} from "./status.ts";

const AT = new Date("2026-12-11T03:15:00.000Z");

describe("backup status journal", () => {
  it("records a set, a failure and a restore proof without losing the others", () => {
    let journal = withBackupFailure(EMPTY_BACKUP_JOURNAL, AT, "run_failed");
    journal = withBackupSuccess(
      journal,
      { at: new Date("2026-12-12T03:15:00.000Z"), bytes: 4096, durationMs: 1500, databases: 3 },
      "verified",
    );
    journal = withRestoreProof(journal, {
      at: new Date("2026-12-13T04:00:00.000Z"),
      ok: true,
      durationMs: 90_000,
    });
    expect(journal).toEqual({
      lastSuccess: {
        at: "2026-12-12T03:15:00.000Z",
        bytes: 4096,
        durationMs: 1500,
        databases: 3,
      },
      offsite: { state: "verified", at: "2026-12-12T03:15:00.000Z" },
      lastFailure: { at: "2026-12-11T03:15:00.000Z", reason: "run_failed" },
      lastRestore: { at: "2026-12-13T04:00:00.000Z", ok: true, durationMs: 90_000 },
    });
    expect(parseBackupJournal(journal)).toEqual(journal);
  });

  it("refuses a journal that is not exactly the shape", () => {
    const good = withBackupFailure(EMPTY_BACKUP_JOURNAL, AT, "busy");
    expect(parseBackupJournal(good)).toEqual(good);
    expect(parseBackupJournal(null)).toBeNull();
    expect(parseBackupJournal([])).toBeNull();
    expect(parseBackupJournal({ ...good, extra: 1 })).toBeNull();
    expect(
      parseBackupJournal({ ...good, lastFailure: { at: "yesterday", reason: "busy" } }),
    ).toBeNull();
    // A reason outside the closed list, or one carrying a message, is refused.
    expect(
      parseBackupJournal({
        ...good,
        lastFailure: { at: AT.toISOString(), reason: "pg_dump failed: /srv/keys" },
      }),
    ).toBeNull();
    expect(
      parseBackupJournal({
        ...good,
        lastFailure: { at: AT.toISOString(), reason: "busy", path: "/srv/kopije" },
      }),
    ).toBeNull();
    expect(
      parseBackupJournal({ ...good, offsite: { state: "kind-of", at: AT.toISOString() } }),
    ).toBeNull();
    expect(
      parseBackupJournal({
        ...good,
        lastSuccess: { at: AT.toISOString(), bytes: -1, durationMs: 1, databases: 1 },
      }),
    ).toBeNull();
    expect(
      parseBackupJournal({
        ...good,
        lastRestore: { at: AT.toISOString(), ok: "yes", durationMs: 1 },
      }),
    ).toBeNull();
  });
});

describe("backup status file and service", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "backup-status-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("reads a missing file as nothing recorded yet", async () => {
    expect(await backupStatusFile(join(dir, "none.json")).read()).toEqual(EMPTY_BACKUP_JOURNAL);
  });

  it("reads a valid file and throws on a broken or foreign one", async () => {
    const journal = withBackupFailure(EMPTY_BACKUP_JOURNAL, AT, "disabled");
    const file = join(dir, "status.json");
    await writeFile(file, JSON.stringify(journal));
    expect(await backupStatusFile(file).read()).toEqual(journal);
    await writeFile(file, "{ not json");
    await expect(backupStatusFile(file).read()).rejects.toThrow("backup journal invalid");
    await writeFile(file, JSON.stringify({ ...journal, secret: "age-secret-key-1" }));
    await expect(backupStatusFile(file).read()).rejects.toThrow("backup journal invalid");
    // A directory cannot be read as a file: unreadable, and the message names no path.
    await expect(backupStatusFile(dir).read()).rejects.toThrow(/^backup journal unreadable$/);
  });

  it("names its source from the environment only when set", () => {
    expect(backupStatusFromEnv({})).toBeNull();
    expect(backupStatusFromEnv({ [BACKUP_STATUS_FILE_ENV]: "" })).toBeNull();
    expect(backupStatusFromEnv({ [BACKUP_STATUS_FILE_ENV]: "/var/status.json" })).not.toBeNull();
  });

  it("answers not_configured without a source or a journal, the journal otherwise", async () => {
    expect(await createBackupService(null).status()).toEqual({ status: "not_configured" });
    expect(await createBackupService({ read: async () => null }).status()).toEqual({
      status: "not_configured",
    });
    expect(await createBackupService({ read: async () => EMPTY_BACKUP_JOURNAL }).status()).toEqual({
      status: "ok",
      body: EMPTY_BACKUP_JOURNAL,
    });
    await expect(
      createBackupService({
        read: () => Promise.reject(new Error("backup journal unreadable")),
      }).status(),
    ).rejects.toThrow("backup journal unreadable");
  });
});
