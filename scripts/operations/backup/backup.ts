// `pnpm backup:create`: the daily encrypted backup of every database in
// scripts/db/databases.ts (POG-BACKUP, DAN-1016; docs/pogon/backup.md).
//
//   DUCTURA_BACKUP_DIR              directory of the backup sets (required)
//   DUCTURA_BACKUP_AGE_RECIPIENT    age public keys, comma-separated (required;
//                                   POGON-BACKUP-DVA-PRIMATELJA: the owner's
//                                   key and the emergency key)
//   DUCTURA_BACKUP_URL_MAIN|LOGS|LEGAL  postgres:// URL of each database (required)
//   DUCTURA_BACKUP_RETENTION_DAYS   days a set is kept (default 30)
//   DUCTURA_PG_BIN_DIR              directory of pg_dump and psql (default PATH)
//   DUCTURA_BACKUP_S3_*             offsite copy on S3-compatible storage
//                                   (POG-BACKUP-S3; off when none is set;
//                                   DUCTURA_BACKUP_S3_RETENTION_DAYS=off leaves
//                                   expiry to the bucket's lifecycle rule)
//
// --require-offsite (the nightly Render cron job, POGON-BACKUP-RASPORED): its
// disk is gone after the run, so without an offsite destination it refuses
// with exit 2 instead of reporting a copy that would not survive.
//
// Exit 0: the set is written and expired sets removed. Exit 1: the backup
// failed and its set was removed, or the offsite copy failed and the local
// set is kept. Exit 2: unusable setting; nothing is started
// and nothing is written, in particular no copy without a recipient and no
// copy while any listed recipient is malformed or repeated. Only a
// closed code, names, sizes, hashes and durations are printed, never a URL.
import { pathToFileURL } from "node:url";

import { DATABASES, isPooledUrl } from "../../db/index.ts";
import {
  AGE_RECIPIENT_ENV,
  ATTACHMENT_DIRECTORY_ENV,
  BackupError,
  ageEncryptor,
  createDatabaseBackup,
  DEFAULT_RETENTION_DAYS,
  isAgeRecipient,
  S3_OFFSITE_ENV,
  S3_RETENTION_OFF,
  s3OffsiteFromEnv,
  uploadBackupSet,
  type BackupErrorCode,
  type Encryptor,
  type Launch,
  type UploadBackupSetOptions,
} from "../../../server/backup/index.ts";
import { processLaunch, splitPassword } from "./launch.ts";

export const BACKUP_DIR_ENV = "DUCTURA_BACKUP_DIR";
export const RETENTION_ENV = "DUCTURA_BACKUP_RETENTION_DAYS";
export const PG_BIN_DIR_ENV = "DUCTURA_PG_BIN_DIR";
/** The argument of the nightly cron job: no copy without an offsite destination. */
export const REQUIRE_OFFSITE_ARG = "--require-offsite";

/** DUCTURA_BACKUP_URL_<NAME> of a database in scripts/db/databases.ts. */
export function urlEnvOf(name: string): string {
  return `DUCTURA_BACKUP_URL_${name.toUpperCase()}`;
}

type Env = Readonly<Record<string, string | undefined>>;

const REFUSED: readonly BackupErrorCode[] = [
  "recipient_invalid",
  "retention_invalid",
  "target_invalid",
  "files_unreadable",
];

/**
 * The recipients of DUCTURA_BACKUP_AGE_RECIPIENT: one or more age public keys
 * separated by commas, blanks around a key ignored. Null when any entry is
 * empty, not an age recipient, or repeated: the copy is then refused, never
 * made for a subset of the keys.
 */
export function parseAgeRecipients(value: string): readonly string[] | null {
  const recipients = value.split(",").map((entry) => entry.trim());
  if (!recipients.every((recipient) => isAgeRecipient(recipient))) return null;
  return new Set(recipients).size === recipients.length ? recipients : null;
}

/**
 * The age adapter of server/backup encrypting to every recipient: its single
 * `--recipient` argument becomes one per key. Any other encrypt call fails
 * (encrypt_failed), so a copy is never made for fewer keys than configured.
 */
export function backupEncryptor(launch: Launch, recipients: readonly string[]): Encryptor {
  const [first] = recipients;
  if (first === undefined || recipients.length === 1) {
    return ageEncryptor({ launch, recipient: first });
  }
  const expected = ["--encrypt", "--recipient", first];
  return ageEncryptor({
    recipient: first,
    launch: (command, args, env) => {
      if (args.length !== expected.length || args.some((arg, i) => arg !== expected[i])) {
        throw new Error("unexpected age arguments");
      }
      return launch(
        command,
        ["--encrypt", ...recipients.flatMap((recipient) => ["--recipient", recipient])],
        env,
      );
    },
  });
}

export async function main(
  env: Env,
  write: (line: string) => void,
  launch: Launch = processLaunch(env["PATH"]),
  offsiteOptions: Pick<UploadBackupSetOptions, "fetch" | "retryDelaysMs" | "now"> = {},
  args: readonly string[] = [],
): Promise<number> {
  const unknown = args.filter((arg) => arg !== REQUIRE_OFFSITE_ARG);
  if (unknown.length > 0) {
    write("backup refused: argument_invalid");
    return 2;
  }
  const recipientList = env[AGE_RECIPIENT_ENV];
  if (recipientList === undefined || recipientList.trim() === "") {
    write(`backup refused: recipient_missing (${AGE_RECIPIENT_ENV})`);
    return 2;
  }
  const recipients = parseAgeRecipients(recipientList);
  if (recipients === null) {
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
  if (offsite.state === "off" && args.includes(REQUIRE_OFFSITE_ARG)) {
    write(`backup refused: offsite_missing (${S3_OFFSITE_ENV.endpoint} and the rest)`);
    return 2;
  }
  if (offsite.state === "on" && offsite.destination.retentionDays === S3_RETENTION_OFF) {
    write("backup offsite retention: off (left to the bucket's lifecycle rule)");
  }
  const missing = DATABASES.map((db) => urlEnvOf(db.name)).filter((name) => !env[name]);
  if (missing.length > 0) {
    write(`backup refused: url_missing (${missing.join(", ")})`);
    return 2;
  }
  // pg_dump needs one session for the whole copy; a transaction pooler gives none.
  const pooled = DATABASES.map((db) => urlEnvOf(db.name)).filter((name) =>
    isPooledUrl(env[name] ?? ""),
  );
  if (pooled.length > 0) {
    write(`backup refused: url_pooled (${pooled.join(", ")})`);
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
      encryptor: backupEncryptor(launch, recipients),
      launch,
      filesDirectory: env[ATTACHMENT_DIRECTORY_ENV] || undefined,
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
    const files = result.manifest.files;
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
        files:
          files === undefined
            ? "off"
            : {
                count: files.count,
                parts: files.parts.length,
                bytes: files.parts.reduce((sum, part) => sum + part.bytes, 0),
                durationMs: files.durationMs,
              },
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
    return REFUSED.includes(code) ? 2 : 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(
    process.env,
    (line) => process.stdout.write(`${line}\n`),
    undefined,
    undefined,
    process.argv.slice(2),
  );
}
