// `pnpm backup:restore <set-dir> <name> [--remote]`: restores one database of
// a backup set (POG-BACKUP, DAN-1016; docs/pogon/backup.md).
//
//   DUCTURA_RESTORE_URL                postgres:// URL of the empty target database (required)
//   DUCTURA_BACKUP_AGE_IDENTITY_FILE   path of the age private key (required)
//   DUCTURA_RESTORE_CONFIRM            only with --remote: the target database's name
//   DUCTURA_PG_BIN_DIR                 directory of pg_restore (default PATH)
//
// The name `files` restores the stored files of the set (TEH-159) into
// DUCTURA_RESTORE_FILES_DIRECTORY, an empty or not yet made directory; no
// database URL is read then.
//
// The target must be local (target_not_local, as scripts/operations/restore-drill);
// a remote one needs --remote and DUCTURA_RESTORE_CONFIRM equal to its
// database name, and is the owner's step by the runbook, never an agent's.
// Exit 0: restored. Exit 1: checksum, decryption or pg_restore failed.
// Exit 2: unusable setting or refused target; nothing was started.
import { pathToFileURL } from "node:url";

import {
  AGE_IDENTITY_ENV,
  BackupError,
  FILES_NAME,
  RESTORE_CONFIRM_ENV,
  ageEncryptor,
  readManifest,
  restoreDatabaseBackup,
  restoreStoredFiles,
  type BackupErrorCode,
  type Launch,
} from "../../../server/backup/index.ts";
import { processLaunch, splitPassword } from "./launch.ts";
import { PG_BIN_DIR_ENV } from "./backup.ts";

export const RESTORE_URL_ENV = "DUCTURA_RESTORE_URL";
export const RESTORE_FILES_ENV = "DUCTURA_RESTORE_FILES_DIRECTORY";

/** Nothing was started: an unusable setting, set or target. */
const REFUSED: readonly BackupErrorCode[] = [
  "identity_missing",
  "manifest_invalid",
  "database_unknown",
  "encryption_mismatch",
  "target_invalid",
  "target_not_local",
  "remote_not_confirmed",
  "files_not_in_set",
  "files_target_not_empty",
];

type Env = Readonly<Record<string, string | undefined>>;

/** Writes the closed code of a failure; gives the exit code. */
export function refuse(error: unknown, write: (line: string) => void): number {
  const code: BackupErrorCode = error instanceof BackupError ? error.code : "restore_failed";
  write(JSON.stringify({ ok: false, problem: code }));
  return REFUSED.includes(code) ? 2 : 1;
}

/** Restores the files of `set` into `directory`; a set of another encryption or without files is refused. */
export async function restoreFiles(
  set: string,
  directory: string,
  launch: Launch,
  identityFile: string,
): Promise<{ count: number; durationMs: number }> {
  const manifest = await readManifest(set);
  const encryptor = ageEncryptor({ launch, identityFile });
  if (manifest.encryption !== encryptor.kind) throw new BackupError("encryption_mismatch");
  if (manifest.files === undefined) throw new BackupError("files_not_in_set");
  return restoreStoredFiles({ set, files: manifest.files, directory, encryptor, launch });
}

export async function main(
  argv: readonly string[],
  env: Env,
  write: (line: string) => void,
  launch: Launch = processLaunch(env["PATH"]),
): Promise<number> {
  const flags = argv.filter((arg) => arg.startsWith("--"));
  const positional = argv.filter((arg) => !arg.startsWith("--"));
  const set = positional[0];
  const name = positional[1];
  const files = name === FILES_NAME;
  const targetUrl = env[files ? RESTORE_FILES_ENV : RESTORE_URL_ENV];
  if (
    set === undefined ||
    name === undefined ||
    positional.length !== 2 ||
    flags.some((flag) => files || flag !== "--remote") ||
    targetUrl === undefined ||
    targetUrl === ""
  ) {
    write(
      `usage: ${RESTORE_URL_ENV}=<url> ${AGE_IDENTITY_ENV}=<file> backup:restore <set-dir> <name> [--remote], or ${RESTORE_FILES_ENV}=<dir> … <set-dir> ${FILES_NAME}`,
    );
    return 2;
  }
  const identityFile = env[AGE_IDENTITY_ENV];
  if (identityFile === undefined || identityFile === "") {
    write(JSON.stringify({ ok: false, problem: "identity_missing" }));
    return 2;
  }
  if (files) {
    try {
      const restored = await restoreFiles(set, targetUrl, launch, identityFile);
      write(JSON.stringify({ ok: true, name, ...restored }));
      return 0;
    } catch (error) {
      return refuse(error, write);
    }
  }
  const target = splitPassword(targetUrl);
  if (target === null) {
    write(JSON.stringify({ ok: false, problem: "target_invalid" }));
    return 2;
  }
  try {
    const result = await restoreDatabaseBackup({
      set,
      name,
      targetUrl: target.url,
      targetPassword: target.password,
      encryptor: ageEncryptor({ launch, identityFile }),
      launch,
      remote: { requested: flags.includes("--remote"), confirmation: env[RESTORE_CONFIRM_ENV] },
      pgBinDir: env[PG_BIN_DIR_ENV],
    });
    write(JSON.stringify({ ok: true, ...result }));
    return 0;
  } catch (error) {
    return refuse(error, write);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.argv.slice(2), process.env, (line) =>
    process.stdout.write(`${line}\n`),
  );
}
