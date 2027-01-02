// `pnpm backup:trial <set-dir>` (TEH-159; docs/pogon/backup.md): proves that
// a set gives back whole works. Restores main into an empty local database and
// the stored files into a temporary directory, then reads every file a row
// names and compares it with the SHA-256 recorded when it was stored.
//
//   DUCTURA_RESTORE_URL                postgres:// URL of the empty local database (required)
//   DUCTURA_BACKUP_AGE_IDENTITY_FILE   path of the age private key (required)
//   DUCTURA_PG_BIN_DIR                 directory of pg_restore (default PATH)
//
// The login needs the rights of ductus_worker on the restored database (the
// superuser of a local cluster has them). A remote target is always refused.
// The restored files are removed at the end; the database is left to look at.
// Prints counts and durations. Exit 0: every file is as recorded. Exit 1: a
// restore failed or a file is changed, missing or unreadable. Exit 2: unusable
// setting; nothing was started.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

import {
  AGE_IDENTITY_ENV,
  BackupError,
  ageEncryptor,
  readManifest,
  restoreDatabaseBackup,
  type Launch,
} from "../../../server/backup/index.ts";
import { withStoredFilesAt } from "../../../server/database/index.ts";
import { checkStoredFiles, type StoredFileReport } from "../../../server/worker/index.ts";
import { PG_BIN_DIR_ENV } from "./backup.ts";
import { processLaunch, splitPassword } from "./launch.ts";
import { RESTORE_URL_ENV, refuse, restoreFiles } from "./restore.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** Compares the files of `directory` with the rows of the database at `url`. */
export async function compareRestored(url: string, directory: string): Promise<StoredFileReport> {
  return withStoredFilesAt(url, async (files) =>
    checkStoredFiles(files, {
      // A reference is a plain file name; anything else counts as unreadable.
      read: async (ref) => {
        if (basename(ref) !== ref) throw new Error("not a file name");
        return readFile(join(directory, ref));
      },
    }),
  );
}

export async function main(
  argv: readonly string[],
  env: Env,
  write: (line: string) => void,
  launch: Launch = processLaunch(env["PATH"]),
  compare: typeof compareRestored = compareRestored,
): Promise<number> {
  const [set] = argv;
  const targetUrl = env[RESTORE_URL_ENV];
  const identityFile = env[AGE_IDENTITY_ENV];
  if (argv.length !== 1 || set === undefined || set.startsWith("--") || !targetUrl) {
    write(`usage: ${RESTORE_URL_ENV}=<url> ${AGE_IDENTITY_ENV}=<file> backup:trial <set-dir>`);
    return 2;
  }
  const started = performance.now();
  let directory: string | undefined;
  try {
    if (!identityFile) throw new BackupError("identity_missing");
    const target = splitPassword(targetUrl);
    if (target === null) throw new BackupError("target_invalid");
    if ((await readManifest(set)).files === undefined) throw new BackupError("files_not_in_set");
    const { dbmateVersion, durationMs } = await restoreDatabaseBackup({
      set,
      name: "main",
      targetUrl: target.url,
      targetPassword: target.password,
      encryptor: ageEncryptor({ launch, identityFile }),
      launch,
      pgBinDir: env[PG_BIN_DIR_ENV],
    });
    directory = await mkdtemp(join(tmpdir(), "ductura-backup-trial-"));
    const files = await restoreFiles(set, directory, launch, identityFile);
    const { refs, ...compared } = await compare(targetUrl, directory);
    const ok = refs.length === 0;
    write(
      JSON.stringify({
        ok,
        set: basename(set),
        main: { dbmateVersion, durationMs },
        files,
        compared,
        ...(ok ? {} : { refs }),
        totalMs: Math.round(performance.now() - started),
      }),
    );
    return ok ? 0 : 1;
  } catch (error) {
    return refuse(error, write);
  } finally {
    if (directory !== undefined) await rm(directory, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.argv.slice(2), process.env, (line) =>
    process.stdout.write(`${line}\n`),
  );
}
