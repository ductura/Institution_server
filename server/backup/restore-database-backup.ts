// POG-BACKUP (DAN-1016, DAN-889 part 1): restores one database of a backup
// set made by create-database-backup.ts. The order is fixed: the target is
// checked first, then the manifest, then the SHA-256 and size of the encrypted
// file against the manifest, and only then is the file decrypted and streamed
// into `pg_restore --single-transaction --exit-on-error` of the target.
//
// By default the target must be local, by the same rule as target_not_local in
// scripts/operations/restore-drill/ (localhost, 127.0.0.1, [::1], *.invalid,
// *.test, *.localhost). A remote target needs both the explicit `--remote`
// flag and a confirmation equal to the target database's name; only the owner
// uses that, by the runbook in docs/pogon/backup.md. An agent never does.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { BackupError, type Encryptor, type Launch } from "./age-encryptor.ts";
import {
  BACKUP_MANIFEST_FILE,
  BACKUP_MANIFEST_FORMAT,
  BACKUP_NAME_PATTERN,
  connection,
  tool,
  type BackupManifest,
  type ManifestEntry,
} from "./create-database-backup.ts";
import { checkDigest, decryptInto } from "./process-streams.ts";
import { FILES_NAME_PATTERN, type FilesEntry, type FilesPart } from "./stored-files.ts";

/** The confirmation of a remote restore: must equal the target database's name. */
export const RESTORE_CONFIRM_ENV = "DUCTURA_RESTORE_CONFIRM";

const LOCAL_HOSTS = /^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9.-]+\.(invalid|test|localhost))$/;
// libpq lets these query parameters replace the host of the URL.
const HOST_PARAMETERS = ["host", "hostaddr", "service"];
const SHA256_HEX = /^[0-9a-f]{64}$/;
const DBMATE_VERSION = /^\d{1,32}$/;

export type RemoteRestore = {
  /** The explicit --remote flag. */
  requested: boolean;
  /** The value of DUCTURA_RESTORE_CONFIRM. */
  confirmation: string | undefined;
};

/** Why `url` may not be restored into; null when it may. */
export function restoreTargetProblem(
  url: string,
  remote: RemoteRestore = { requested: false, confirmation: undefined },
): "target_invalid" | "target_not_local" | "remote_not_confirmed" | null {
  // libpq does not know URI fragments: in `.../scratch#?host=prod&dbname=x`
  // it reads host and dbname from after the `#`, where URL puts them in
  // `hash`, outside searchParams (Codex P1 on #1083). Any `#` is refused.
  if (url.includes("#")) return "target_invalid";
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "target_invalid";
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") return "target_invalid";
  // No password in the URL (it would reach argv), and no `dbname` parameter:
  // libpq would take it over the path, and the confirmation is of the path.
  if (
    parsed.password !== "" ||
    parsed.searchParams.has("password") ||
    parsed.searchParams.has("dbname")
  ) {
    return "target_invalid";
  }
  // The name as written: an encoded one cannot be compared with the confirmation.
  const database = parsed.pathname.slice(1);
  if (!/^[A-Za-z0-9_.-]{1,63}$/.test(database)) return "target_invalid";
  const local =
    LOCAL_HOSTS.test(parsed.hostname.toLowerCase()) &&
    !HOST_PARAMETERS.some((name) => parsed.searchParams.has(name));
  if (local) return null;
  if (!remote.requested) return "target_not_local";
  return remote.confirmation === database ? null : "remote_not_confirmed";
}

function readEntry(value: unknown): ManifestEntry | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const own = value as Record<string, unknown>;
  const { name, file, sha256, bytes, dbmateVersion, durationMs } = own;
  if (
    typeof name !== "string" ||
    !BACKUP_NAME_PATTERN.test(name) ||
    FILES_NAME_PATTERN.test(name) ||
    file !== `${name}.dump.age` ||
    typeof sha256 !== "string" ||
    !SHA256_HEX.test(sha256) ||
    typeof bytes !== "number" ||
    !Number.isSafeInteger(bytes) ||
    bytes < 0 ||
    typeof dbmateVersion !== "string" ||
    !DBMATE_VERSION.test(dbmateVersion) ||
    typeof durationMs !== "number" ||
    !Number.isFinite(durationMs)
  ) {
    return null;
  }
  return { name, file, sha256, bytes, dbmateVersion, durationMs };
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** The `files` of a manifest: parts in order, none missing, their counts adding up. */
function readFiles(value: unknown): FilesEntry | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { count, parts, durationMs } = value as Record<string, unknown>;
  if (!isCount(count) || !Array.isArray(parts) || !isCount(durationMs)) return null;
  const read: FilesPart[] = [];
  for (const [index, part] of (parts as unknown[]).entries()) {
    if (typeof part !== "object" || part === null) return null;
    const { file, sha256, bytes, count: held } = part as Record<string, unknown>;
    if (
      file !== `files_${String(index + 1).padStart(3, "0")}.dump.age` ||
      typeof sha256 !== "string" ||
      !SHA256_HEX.test(sha256) ||
      !isCount(bytes) ||
      !isCount(held)
    ) {
      return null;
    }
    read.push({ file, sha256, bytes, count: held });
  }
  return read.reduce((sum, part) => sum + part.count, 0) === count
    ? { count, parts: read, durationMs }
    : null;
}

/** The manifest of a set, checked field by field; anything else is manifest_invalid. */
export async function readManifest(set: string): Promise<BackupManifest> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(join(set, BACKUP_MANIFEST_FILE), "utf8"));
  } catch {
    throw new BackupError("manifest_invalid");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new BackupError("manifest_invalid");
  }
  const own = value as Record<string, unknown>;
  const { format, createdAt, encryption, databases } = own;
  if (
    format !== BACKUP_MANIFEST_FORMAT ||
    typeof createdAt !== "string" ||
    Number.isNaN(Date.parse(createdAt)) ||
    typeof encryption !== "string" ||
    !Array.isArray(databases)
  ) {
    throw new BackupError("manifest_invalid");
  }
  const entries = (databases as unknown[]).map(readEntry);
  if (entries.some((entry) => entry === null)) throw new BackupError("manifest_invalid");
  const valid = entries as ManifestEntry[];
  if (new Set(valid.map((entry) => entry.name)).size !== valid.length) {
    throw new BackupError("manifest_invalid");
  }
  const manifest: BackupManifest = { format, createdAt, encryption, databases: valid };
  // A set made before TEH-159, or without the directory, has no `files`.
  if (own["files"] !== undefined) {
    const files = readFiles(own["files"]);
    if (files === null) throw new BackupError("manifest_invalid");
    manifest.files = files;
  }
  return manifest;
}

export type RestoreOptions = {
  /** The set directory (holds manifest.json). */
  set: string;
  /** The database of the set to restore (main, logs, legal). */
  name: string;
  /** postgres:// URL of the target database (no password), which must exist and be empty. */
  targetUrl: string;
  /** The target's password, handed to pg_restore only as PGPASSWORD. */
  targetPassword?: string | undefined;
  encryptor: Encryptor;
  launch: Launch;
  remote?: RemoteRestore;
  /** Directory of pg_restore; default PATH. */
  pgBinDir?: string | undefined;
  clock?: () => number;
};

export type RestoreResult = {
  name: string;
  dbmateVersion: string;
  durationMs: number;
};

export async function restoreDatabaseBackup(options: RestoreOptions): Promise<RestoreResult> {
  const problem = restoreTargetProblem(options.targetUrl, options.remote);
  if (problem !== null) throw new BackupError(problem);
  const manifest = await readManifest(options.set);
  if (manifest.encryption !== options.encryptor.kind) throw new BackupError("encryption_mismatch");
  const entry = manifest.databases.find((candidate) => candidate.name === options.name);
  if (entry === undefined) throw new BackupError("database_unknown");
  const file = join(options.set, entry.file);
  await checkDigest(file, entry);

  const clock = options.clock ?? (() => performance.now());
  const started = clock();
  const target = connection(options.targetUrl, options.targetPassword);
  const child = options.launch(
    tool(options.pgBinDir, "pg_restore"),
    ["--single-transaction", "--exit-on-error", "--no-password", `--dbname=${target.url}`],
    target.env,
  );
  await decryptInto(child, options.encryptor, file, "restore_failed");
  return {
    name: entry.name,
    dbmateVersion: entry.dbmateVersion,
    durationMs: Math.max(0, Math.round(clock() - started)),
  };
}
