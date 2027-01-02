// The two ways a backup talks to a tool: a tool's output encrypted into a new
// file of the set, and a file of the set checked, decrypted and fed to a tool.
// A plain copy never reaches the disk in either direction.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { PassThrough } from "node:stream";
import { pipeline } from "node:stream/promises";

import {
  BackupError,
  closed,
  drain,
  exitOf,
  keepTail,
  type BackupErrorCode,
  type Encryptor,
  type LaunchedProcess,
} from "./age-encryptor.ts";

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

/** Encrypts everything `child` prints into the new file `target`; gives its digest. */
export async function encryptOutput(
  child: LaunchedProcess,
  encryptor: Encryptor,
  target: string,
  failure: BackupErrorCode,
): Promise<{ sha256: string; bytes: number }> {
  const exited = exitOf(child);
  const diagnostics = keepTail(child.stderr);
  if (child.stdout === null) throw new BackupError(failure);
  // Attach before the encryptor opens its target. Node resumes a child's stdout
  // on exit, which would otherwise discard the output of a fast tool.
  const output = new PassThrough();
  const captured = pipeline(child.stdout, output);
  // Drain on encryption failure so the tool never blocks on a full pipe.
  const encrypted = Promise.resolve()
    .then(() => encryptor.encrypt(output, target))
    .catch((error: unknown) => {
      drain(output);
      throw error;
    });
  const [tool, capture, encryption] = await Promise.allSettled([exited, captured, encrypted]);
  if (encryption.status === "rejected") {
    throw encryption.reason instanceof BackupError
      ? encryption.reason
      : new BackupError("encrypt_failed");
  }
  if (tool.status === "rejected" || tool.value !== 0 || capture.status === "rejected") {
    throw new BackupError(failure, diagnostics());
  }
  return fileDigest(target);
}

/** checksum_mismatch unless the file is, byte for byte, the one the manifest describes. */
export async function checkDigest(
  path: string,
  expected: { readonly sha256: string; readonly bytes: number },
): Promise<void> {
  const digest = await fileDigest(path).catch(() => null);
  if (digest === null || digest.sha256 !== expected.sha256 || digest.bytes !== expected.bytes) {
    throw new BackupError("checksum_mismatch");
  }
}

/** Decrypts `source` into the input of `child` and waits for both. */
export async function decryptInto(
  child: LaunchedProcess,
  encryptor: Encryptor,
  source: string,
  failure: BackupErrorCode,
): Promise<void> {
  const exited = exitOf(child);
  const diagnostics = keepTail(child.stderr);
  drain(child.stdout);
  const stdin = child.stdin;
  if (stdin === null) throw new BackupError(failure);
  stdin.on("error", () => {});
  const stdinClosed = closed(stdin).catch(() => {});
  // A decryption that fails ends the tool's input, so a single transaction
  // rolls back instead of waiting for more.
  const decrypted = encryptor.decrypt(source, stdin).catch((error: unknown) => {
    stdin.end();
    throw error;
  });
  const [tool, decryption] = await Promise.allSettled([exited, decrypted]);
  await stdinClosed;
  if (decryption.status === "rejected") {
    throw decryption.reason instanceof BackupError
      ? decryption.reason
      : new BackupError("decrypt_failed");
  }
  if (tool.status === "rejected" || tool.value !== 0) {
    throw new BackupError(failure, diagnostics());
  }
}
