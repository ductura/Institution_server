// `pnpm backup:create`: the daily encrypted backup of every database in
// scripts/db/databases.ts (POG-BACKUP, DAN-1016; docs/pogon/backup.md).
//
//   DUCTURA_BACKUP_DIR              directory of the backup sets (required)
//   DUCTURA_BACKUP_AGE_RECIPIENT    age public key (required)
//   DUCTURA_BACKUP_URL_MAIN|LOGS|LEGAL  postgres:// URL of each database (required)
//   DUCTURA_BACKUP_RETENTION_DAYS   days a set is kept (default 30)
//   DUCTURA_PG_BIN_DIR              directory of pg_dump and psql (default PATH)
//   DUCTURA_BACKUP_S3_*             offsite copy on S3-compatible storage
//                                   (POG-BACKUP-S3; off when none is set)
//
// Exit 0: the set is written and expired sets removed. Exit 1: the backup
// failed and its set was removed, or the offsite copy failed and the local
// set is kept. Exit 2: unusable setting; nothing is started
// and nothing is written, in particular no copy without a recipient. Only a
// closed code, names, sizes, hashes and durations are printed, never a URL.
import { pathToFileURL } from "node:url";

import { DATABASES } from "../../db/index.ts";
import {
  AGE_RECIPIENT_ENV,
  BackupError,
  ageEncryptor,
  createDatabaseBackup,
  DEFAULT_RETENTION_DAYS,
  isAgeRecipient,
  s3OffsiteFromEnv,
  uploadBackupSet,
  type Launch,
  type UploadBackupSetOptions,
} from "../../../server/backup/index.ts";
import { processLaunch, splitPassword } from "./launch.ts";

export const BACKUP_DIR_ENV = "DUCTURA_BACKUP_DIR";
export const RETENTION_ENV = "DUCTURA_BACKUP_RETENTION_DAYS";
export const PG_BIN_DIR_ENV = "DUCTURA_PG_BIN_DIR";

/** DUCTURA_BACKUP_URL_<NAME> of a database in scripts/db/databases.ts. */
export function urlEnvOf(name: string): string {
  return `DUCTURA_BACKUP_URL_${name.toUpperCase()}`;
}

type Env = Readonly<Record<string, string | undefined>>;

export async function main(
  env: Env,
  write: (line: string) => void,
  launch: Launch = processLaunch(env["PATH"]),
  offsiteOptions: Pick<UploadBackupSetOptions, "fetch" | "retryDelaysMs" | "now"> = {},
): Promise<number> {
  const recipient = env[AGE_RECIPIENT_ENV];
  if (recipient === undefined || recipient === "") {
    write(`backup refused: recipient_missing (${AGE_RECIPIENT_ENV})`);
    return 2;
  }
  if (!isAgeRecipient(recipient)) {
    write(`backup refused: recipient_invalid (${AGE_RECIPIENT_ENV})`);
    return 2;
  }
  const directory = env[BACKUP_DIR_ENV];
  if (directory === undefined || directory === "") {
    write(`backup refused: directory_missing (${BACKUP_DIR_ENV})`);
    return 2;
  }
  const offsite = s3OffsiteFromEnv(env);
  if (offsite.state === "invalid") {
    write(`backup refused: s3_config_invalid (${offsite.variables.join(", ")})`);
    return 2;
  }
  const missing = DATABASES.map((db) => urlEnvOf(db.name)).filter((name) => !env[name]);
  if (missing.length > 0) {
    write(`backup refused: url_missing (${missing.join(", ")})`);
    return 2;
  }
  const databases = DATABASES.map((db) => ({
    name: db.name,
    ...splitPassword(env[urlEnvOf(db.name)] ?? ""),
  }));
  if (databases.some((db) => db.url === undefined)) {
    write(JSON.stringify({ ok: false, problem: "target_invalid" }));
    return 2;
  }
  const retentionText = env[RETENTION_ENV];
  const retentionDays =
    retentionText === undefined || retentionText === ""
      ? DEFAULT_RETENTION_DAYS
      : /^\d{1,4}$/.test(retentionText)
        ? Number(retentionText)
        : Number.NaN;
  try {
    const result = await createDatabaseBackup({
      databases: databases.map((db) => ({
        name: db.name,
        url: db.url ?? "",
        password: db.password,
      })),
      directory,
      encryptor: ageEncryptor({ launch, recipient }),
      launch,
      retentionDays,
      pgBinDir: env[PG_BIN_DIR_ENV],
    });
    let uploaded: Awaited<ReturnType<typeof uploadBackupSet>> | null = null;
    if (offsite.state === "on") {
      try {
        uploaded = await uploadBackupSet({
          set: result.set,
          destination: offsite.destination,
          ...offsiteOptions,
        });
      } catch (error) {
        // The local set is complete and stays; only the offsite copy failed.
        const code = error instanceof BackupError ? error.code : "s3_upload_failed";
        write(JSON.stringify({ ok: false, problem: code, set: result.set, local: "kept" }));
        return 1;
      }
    }
    write(
      JSON.stringify({
        ok: true,
        set: result.set,
        databases: result.manifest.databases.map(
          ({ name, bytes, sha256, dbmateVersion, durationMs }) => ({
            name,
            bytes,
            sha256,
            dbmateVersion,
            durationMs,
          }),
        ),
        removed: result.removed.length,
        offsite:
          uploaded === null
            ? "off"
            : {
                location: uploaded.location,
                objects: uploaded.objects,
                bytes: uploaded.bytes,
                verified: uploaded.verified,
                removed: uploaded.removed.length,
              },
      }),
    );
    return 0;
  } catch (error) {
    const code = error instanceof BackupError ? error.code : "dump_failed";
    write(JSON.stringify({ ok: false, problem: code }));
    return code === "recipient_invalid" || code === "retention_invalid" || code === "target_invalid"
      ? 2
      : 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.env, (line) => process.stdout.write(`${line}\n`));
}
