// POG-BACKUP (DAN-1016, DAN-889 part 1, DAN-1021; Ductus
// docs/backend/baza-i-pogon.md §4.7): the daily logical backup of every
// database. Each database (main, logs, legal: scripts/db/databases.ts, handed
// over by the caller) is dumped with `pg_dump --format=custom`, streamed
// through the Encryptor into `<name>.dump.age` of a new set directory, and
// described in manifest.json: SHA-256 and size of the encrypted file, the last
// dbmate version of the database, the time and the measured duration. Only
// after the whole set is written are sets older than the retention removed, so
// a failed night never costs an old copy. A failed set is removed whole.
//
// Passwords never go through argv: the URL carries none (one in it is refused)
// and the password goes to the child as PGPASSWORD; the CLI splits it off.
// Nothing from a process or a URL is reported, only closed codes.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  BackupError,
  drain,
  exitOf,
  keepTail,
  type Encryptor,
  type Launch,
  type ProcessEnv,
} from "./age-encryptor.ts";

export const BACKUP_MANIFEST_FORMAT = "ductura-backup-v1";
export const BACKUP_MANIFEST_FILE = "manifest.json";
export const DEFAULT_RETENTION_DAYS = 30;
export const MAX_RETENTION_DAYS = 3650;
/** Set directories are `ductura-backup-YYYYMMDDTHHMMSSZ`; nothing else is ever removed. */
export const BACKUP_SET_PATTERN = /^ductura-backup-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;
/** A database name in a set: the file is `<name>.dump.age`. */
export const BACKUP_NAME_PATTERN = /^[a-z][a-z0-9_]{0,62}$/;

export type BackupDatabase = {
  /** The name in scripts/db/databases.ts (main, logs, legal). */
  readonly name: string;
  /** postgres:// URL of the database, without a password. */
  readonly url: string;
  /** The password, handed to the child only as PGPASSWORD. */
  readonly password?: string | undefined;
};

export type ManifestEntry = {
  name: string;
  file: string;
  sha256: string;
  bytes: number;
  /** The highest version in the database's schema_migrations (dbmate). */
  dbmateVersion: string;
  durationMs: number;
};

export type BackupManifest = {
  format: typeof BACKUP_MANIFEST_FORMAT;
  createdAt: string;
  encryption: string;
  databases: ManifestEntry[];
};

export type CreateBackupOptions = {
  databases: readonly BackupDatabase[];
  /** The directory that holds the sets. */
  directory: string;
  encryptor: Encryptor;
  launch: Launch;
  retentionDays?: number;
  /** Directory of pg_dump and psql; default PATH. */
  pgBinDir?: string | undefined;
  now?: () => Date;
  clock?: () => number;
};

export type CreateBackupResult = {
  /** The new set directory. */
  set: string;
  manifest: BackupManifest;
  /** Names of the old sets that were removed. */
  removed: string[];
};

/** A postgres:// URL without a password, and the password as PGPASSWORD. */
export function connection(
  url: string,
  password: string | undefined,
): { url: string; env: ProcessEnv } {
  // libpq reads parameters after a `#` that URL keeps out of the query.
  if (url.includes("#")) throw new BackupError("target_invalid");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new BackupError("target_invalid");
  }
  if (
    (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") ||
    parsed.password !== "" ||
    parsed.searchParams.has("password")
  ) {
    throw new BackupError("target_invalid");
  }
  return {
    url: parsed.toString(),
    env: password === undefined || password === "" ? {} : { PGPASSWORD: password },
  };
}

export function tool(pgBinDir: string | undefined, name: string): string {
  return pgBinDir === undefined || pgBinDir === "" ? name : join(pgBinDir, name);
}

/** SHA-256 (hex) and size of a file, read as a stream. */
export async function fileDigest(path: string): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    const buffer = chunk as Buffer;
    hash.update(buffer);
    bytes += buffer.length;
  }
  return { sha256: hash.digest("hex"), bytes };
}

function setName(date: Date): string {
  const iso = date.toISOString(); // 2026-11-29T03:15:00.000Z
  return `ductura-backup-${iso.slice(0, 19).replace(/[-:]/g, "")}Z`;
}

/** The UTC time in a set name, or null for any other name. */
export function backupSetTime(name: string): number | null {
  const match = BACKUP_SET_PATTERN.exec(name);
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match.map(Number) as number[];
  const time = Date.UTC(y!, mo! - 1, d!, h!, mi!, s!);
  return Number.isNaN(time) ? null : time;
}

async function readVersion(
  launch: Launch,
  psql: string,
  database: BackupDatabase,
): Promise<string> {
  const target = connection(database.url, database.password);
  const child = launch(
    psql,
    [
      "--no-psqlrc",
      "--no-password",
      "--tuples-only",
      "--no-align",
      "--set=ON_ERROR_STOP=1",
      `--dbname=${target.url}`,
      "--command=SELECT max(version) FROM public.schema_migrations",
    ],
    target.env,
  );
  const exited = exitOf(child);
  drain(child.stderr);
  let out = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    if (out.length < 256) out += chunk;
  });
  let code: number;
  try {
    code = await exited;
  } catch {
    throw new BackupError("version_unreadable");
  }
  const version = out.trim();
  if (code !== 0 || !/^\d{1,32}$/.test(version)) throw new BackupError("version_unreadable");
  return version;
}

async function dumpOne(
  options: CreateBackupOptions,
  database: BackupDatabase,
  setDir: string,
  clock: () => number,
): Promise<ManifestEntry> {
  const started = clock();
  const dbmateVersion = await readVersion(options.launch, tool(options.pgBinDir, "psql"), database);
  const file = `${database.name}.dump.age`;
  const target = connection(database.url, database.password);
  const child = options.launch(
    tool(options.pgBinDir, "pg_dump"),
    ["--format=custom", "--no-password", `--dbname=${target.url}`],
    target.env,
  );
  const exited = exitOf(child);
  const diagnostics = keepTail(child.stderr);
  if (child.stdout === null) throw new BackupError("dump_failed");
  const stdout = child.stdout;
  // An encryptor that fails stops reading; the rest of the dump is drained so
  // pg_dump never blocks on a full pipe.
  const encrypted = options.encryptor
    .encrypt(stdout, join(setDir, file))
    .catch((error: unknown) => {
      drain(stdout);
      throw error;
    });
  const [dump, encryption] = await Promise.allSettled([exited, encrypted]);
  if (encryption.status === "rejected") {
    throw encryption.reason instanceof BackupError
      ? encryption.reason
      : new BackupError("encrypt_failed");
  }
  if (dump.status === "rejected" || dump.value !== 0) {
    throw new BackupError("dump_failed", diagnostics());
  }
  const digest = await fileDigest(join(setDir, file));
  return {
    name: database.name,
    file,
    sha256: digest.sha256,
    bytes: digest.bytes,
    dbmateVersion,
    durationMs: Math.max(0, Math.round(clock() - started)),
  };
}

/** Removes the sets in `directory` older than `retentionDays` before `now`, never `keep`. */
export async function removeExpiredSets(
  directory: string,
  retentionDays: number,
  now: Date,
  keep: string,
): Promise<string[]> {
  const limit = now.getTime() - retentionDays * 86_400_000;
  const removed: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === keep) continue;
    const time = backupSetTime(entry.name);
    if (time === null || time >= limit) continue;
    await rm(join(directory, entry.name), { recursive: true, force: true });
    removed.push(entry.name);
  }
  return removed.sort();
}

export async function createDatabaseBackup(
  options: CreateBackupOptions,
): Promise<CreateBackupResult> {
  const retentionDays = options.retentionDays ?? DEFAULT_RETENTION_DAYS;
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > MAX_RETENTION_DAYS) {
    throw new BackupError("retention_invalid");
  }
  const names = options.databases.map((database) => database.name);
  if (
    names.length === 0 ||
    new Set(names).size !== names.length ||
    !names.every((name) => BACKUP_NAME_PATTERN.test(name))
  ) {
    throw new BackupError("database_unknown");
  }
  for (const database of options.databases) connection(database.url, database.password);
  const now = (options.now ?? (() => new Date()))();
  const clock = options.clock ?? (() => performance.now());
  const set = setName(now);
  const setDir = join(options.directory, set);
  await mkdir(options.directory, { recursive: true, mode: 0o700 });
  try {
    await mkdir(setDir, { mode: 0o700 });
  } catch {
    throw new BackupError("set_exists");
  }
  let manifest: BackupManifest;
  try {
    const entries: ManifestEntry[] = [];
    for (const database of options.databases) {
      entries.push(await dumpOne(options, database, setDir, clock));
    }
    manifest = {
      format: BACKUP_MANIFEST_FORMAT,
      createdAt: now.toISOString(),
      encryption: options.encryptor.kind,
      databases: entries,
    };
    const temporary = join(setDir, `${BACKUP_MANIFEST_FILE}.tmp`);
    await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporary, join(setDir, BACKUP_MANIFEST_FILE));
  } catch (error) {
    await rm(setDir, { recursive: true, force: true });
    throw error instanceof BackupError ? error : new BackupError("dump_failed");
  }
  // A set without a manifest is not a backup; checked before anything old goes.
  await stat(join(setDir, BACKUP_MANIFEST_FILE));
  const removed = await removeExpiredSets(options.directory, retentionDays, now, set);
  return { set: setDir, manifest, removed };
}
