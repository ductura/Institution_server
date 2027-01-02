// POG-BACKUP (DAN-1016, DAN-889 part 1; Ductus docs/backend/baza-i-pogon.md
// §4.7): the encryption port of the daily database backup and its age adapter.
// A dump never reaches the disk in plain form: pg_dump's output is streamed
// through the encryptor into the backup file, and a restore streams the
// decrypted file straight into pg_restore.
//
// server/ may not start processes itself (scripts/lint-rules/dynamic-load.ts
// allows no node:child_process here), so the caller hands over a `Launch`; the
// CLI in scripts/operations/backup/ gives node's spawn, the tests a fake one.
// Every failure is a closed code (`BackupError`), never a value from a process.
import { createReadStream } from "node:fs";
import { open, rm, type FileHandle } from "node:fs/promises";

export type ProcessEnv = Readonly<Record<string, string>>;

/** A started process as the backup uses it; node's ChildProcess fits. */
export type LaunchedProcess = {
  readonly stdin: NodeJS.WritableStream | null;
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stderr: NodeJS.ReadableStream | null;
  once(event: "error", listener: (error: Error) => void): unknown;
  once(event: "close", listener: (code: number | null) => void): unknown;
};

/**
 * Starts `command` with `args` (no shell) and exactly `env` on top of PATH:
 * no PG* or other variable of the caller reaches the child.
 */
export type Launch = (command: string, args: readonly string[], env: ProcessEnv) => LaunchedProcess;

export const BACKUP_ERROR_CODES = [
  "recipient_missing",
  "recipient_invalid",
  "identity_missing",
  "encrypt_failed",
  "decrypt_failed",
  "dump_failed",
  "version_unreadable",
  "retention_invalid",
  "set_exists",
  "manifest_invalid",
  "database_unknown",
  "checksum_mismatch",
  "encryption_mismatch",
  "target_invalid",
  "target_not_local",
  "remote_not_confirmed",
  "restore_failed",
  // TEH-159: the stored files (pictures, research attachments, drawings).
  "files_unreadable",
  "files_dump_failed",
  "files_not_in_set",
  "files_target_not_empty",
  "files_restore_failed",
  // POG-BACKUP-S3: the offsite copy on S3-compatible storage.
  "s3_config_invalid",
  "s3_object_too_large",
  "s3_upload_failed",
  "s3_verify_failed",
  "s3_retention_failed",
] as const;
export type BackupErrorCode = (typeof BACKUP_ERROR_CODES)[number];

/**
 * A backup or restore that did not happen; `code` is the whole answer.
 * `diagnostics` is the end of the failed tool's stderr. It may hold values from
 * the database, so it stays in memory: the CLI never prints it, only a test or
 * an operator's debugger reads it.
 */
export class BackupError extends Error {
  readonly code: BackupErrorCode;
  readonly diagnostics: string;
  constructor(code: BackupErrorCode, diagnostics = "") {
    super(`backup: ${code}`);
    this.name = "BackupError";
    this.code = code;
    this.diagnostics = diagnostics;
  }
}

/** Encrypts and decrypts backup files; the adapter is age, the tests use their own. */
export type Encryptor = {
  /** Written into the manifest; a restore refuses a set made by another kind. */
  readonly kind: string;
  /**
   * Encrypts everything `plain` yields into the new file `target` (mode 0600,
   * never overwritten). On failure `target` is removed and a BackupError thrown.
   */
  encrypt(plain: NodeJS.ReadableStream, target: string): Promise<void>;
  /** Decrypts the file `source` into `plain` and ends it. */
  decrypt(source: string, plain: NodeJS.WritableStream): Promise<void>;
};

/** The age recipient (public key) backups are encrypted to. */
export const AGE_RECIPIENT_ENV = "DUCTURA_BACKUP_AGE_RECIPIENT";
/** Path to the age identity file (private key); only a restore needs it. */
export const AGE_IDENTITY_ENV = "DUCTURA_BACKUP_AGE_IDENTITY_FILE";

// An age X25519 recipient: "age1" and 58 characters of the bech32 alphabet.
const AGE_RECIPIENT = /^age1[ac-hj-np-z02-9]{58}$/;

/** Whether `value` is an age X25519 recipient (public key). */
export function isAgeRecipient(value: string | undefined): boolean {
  return value !== undefined && AGE_RECIPIENT.test(value);
}

/** Resolves with the exit code (null for a signal: -1); rejects when it cannot start. */
export function exitOf(child: LaunchedProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code ?? -1));
  });
}

/** Resolves when `stream` has flushed and closed; rejects on its error. */
export function closed(stream: NodeJS.WritableStream): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.once("error", reject);
    stream.once("close", () => resolve());
  });
}

/** Reads and drops a process's diagnostics: they may hold values and are never printed. */
export function drain(stream: NodeJS.ReadableStream | null): void {
  stream?.on("error", () => {});
  stream?.resume();
}

const DIAGNOSTICS_LIMIT = 8192;

/** Reads a process's diagnostics and keeps only their last 8 KiB, in memory. */
export function keepTail(stream: NodeJS.ReadableStream | null): () => string {
  let kept = "";
  stream?.on("error", () => {});
  stream?.setEncoding("utf8");
  stream?.on("data", (chunk: string) => {
    kept = (kept + chunk).slice(-DIAGNOSTICS_LIMIT);
  });
  return () => kept;
}

/** Pipes `from` into `to`; an error on either side ends in the awaited exit, not a crash. */
export function feed(from: NodeJS.ReadableStream, to: NodeJS.WritableStream | null): void {
  if (to === null) {
    drain(from);
    return;
  }
  // A destination that closes early (a process that exited) would leave
  // `from` paused for ever, so its producer never ends: the rest is drained.
  const stop = (): void => {
    from.unpipe(to);
    drain(from);
  };
  to.on("error", stop);
  to.once("close", stop);
  from.on("error", () => to.end());
  from.pipe(to);
}

export type AgeEncryptorOptions = {
  launch: Launch;
  /** The age recipient; required for encrypt. */
  recipient?: string | undefined;
  /** Path of the identity file; required for decrypt. */
  identityFile?: string | undefined;
  /** The age binary; default "age" on PATH. */
  command?: string;
};

/**
 * The age adapter. A missing or malformed recipient is refused before any
 * process starts or any file is made, so no plain copy can ever be written.
 */
export function ageEncryptor(options: AgeEncryptorOptions): Encryptor {
  const command = options.command ?? "age";
  return {
    kind: "age",
    async encrypt(plain, target) {
      const recipient = options.recipient;
      if (recipient === undefined || recipient === "") throw new BackupError("recipient_missing");
      if (!AGE_RECIPIENT.test(recipient)) throw new BackupError("recipient_invalid");
      // Opened before anything starts: an existing file is never touched, and
      // only a file this call made is removed on failure.
      let handle: FileHandle;
      try {
        handle = await open(target, "wx", 0o600);
      } catch {
        throw new BackupError("encrypt_failed");
      }
      const out = handle.createWriteStream();
      const written = closed(out);
      try {
        const child = options.launch(command, ["--encrypt", "--recipient", recipient], {});
        const exited = exitOf(child);
        drain(child.stderr);
        feed(plain, child.stdin);
        if (child.stdout === null) out.end();
        else feed(child.stdout, out);
        const [code] = await Promise.all([exited, written]);
        if (code !== 0) throw new BackupError("encrypt_failed");
      } catch {
        out.destroy();
        await written.catch(() => {});
        await rm(target, { force: true });
        throw new BackupError("encrypt_failed");
      }
    },
    async decrypt(source, plain) {
      const identity = options.identityFile;
      if (identity === undefined || identity === "") throw new BackupError("identity_missing");
      try {
        const child = options.launch(command, ["--decrypt", "--identity", identity], {});
        const exited = exitOf(child);
        drain(child.stderr);
        feed(createReadStream(source), child.stdin);
        if (child.stdout === null) plain.end();
        else feed(child.stdout, plain);
        if ((await exited) !== 0) throw new BackupError("decrypt_failed");
      } catch {
        throw new BackupError("decrypt_failed");
      }
    },
  };
}

/** The age adapter from the environment: recipient and identity file by name. */
export function ageEncryptorFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  launch: Launch,
): Encryptor {
  return ageEncryptor({
    launch,
    recipient: env[AGE_RECIPIENT_ENV],
    identityFile: env[AGE_IDENTITY_ENV],
  });
}
