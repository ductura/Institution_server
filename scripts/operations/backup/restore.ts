// `pnpm backup:restore <set-dir> <name> [--remote]`: restores one database of
// a backup set (POG-BACKUP, DAN-1016; docs/pogon/backup.md).
//
//   DUCTURA_RESTORE_URL                postgres:// URL of the empty target database (required)
//   DUCTURA_BACKUP_AGE_IDENTITY_FILE   path of the age private key (required)
//   DUCTURA_RESTORE_CONFIRM            only with --remote: the target database's name
//   DUCTURA_PG_BIN_DIR                 directory of pg_restore (default PATH)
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
  RESTORE_CONFIRM_ENV,
  ageEncryptor,
  restoreDatabaseBackup,
  type BackupErrorCode,
  type Launch,
} from "../../../server/backup/index.ts";
import { processLaunch, splitPassword } from "./launch.ts";
import { PG_BIN_DIR_ENV } from "./backup.ts";

export const RESTORE_URL_ENV = "DUCTURA_RESTORE_URL";

const REFUSED: readonly BackupErrorCode[] = [
  "identity_missing",
  "manifest_invalid",
  "database_unknown",
  "encryption_mismatch",
  "target_invalid",
  "target_not_local",
  "remote_not_confirmed",
];

type Env = Readonly<Record<string, string | undefined>>;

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
  const targetUrl = env[RESTORE_URL_ENV];
  if (
    set === undefined ||
    name === undefined ||
    positional.length !== 2 ||
    flags.some((flag) => flag !== "--remote") ||
    targetUrl === undefined ||
    targetUrl === ""
  ) {
    write(
      `usage: ${RESTORE_URL_ENV}=<url> ${AGE_IDENTITY_ENV}=<file> backup:restore <set-dir> <name> [--remote]`,
    );
    return 2;
  }
  const identityFile = env[AGE_IDENTITY_ENV];
  if (identityFile === undefined || identityFile === "") {
    write(JSON.stringify({ ok: false, problem: "identity_missing" }));
    return 2;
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
    const code: BackupErrorCode = error instanceof BackupError ? error.code : "restore_failed";
    write(JSON.stringify({ ok: false, problem: code }));
    return REFUSED.includes(code) ? 2 : 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.argv.slice(2), process.env, (line) =>
    process.stdout.write(`${line}\n`),
  );
}
