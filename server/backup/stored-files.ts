// TEH-159: the files of the attachment storage (pictures, research attachments,
// drawings, course files) in a backup set. A database copy alone gives back a work whose
// pictures are gone. The files are read after the databases are dumped: a
// file is written before its row, so every file a dumped row names is here.
//
// The directory goes through `tar` and the Encryptor in parts of about 1 GiB
// (`files_001.dump.age`, ...), so a part always fits one offsite object. Only
// names the storage gives (a UUID) are taken; a half-written `*.tmp` is not.
import { lstat, mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

import { BackupError, type Encryptor, type Launch } from "./age-encryptor.ts";
import { checkDigest, decryptInto, encryptOutput } from "./process-streams.ts";

/** Where the attachment storage keeps its files (server/http/attachments/storage.ts). */
export const ATTACHMENT_DIRECTORY_ENV = "DUCTURA_ATTACHMENT_DIRECTORY";
/** Plain bytes after which a part is closed. */
export const FILES_PART_BYTES = 1024 ** 3;
/** What `backup:restore` calls the files of a set. */
export const FILES_NAME = "files";
/** `files` and `files_001` and on: no database of a set may take such a name. */
export const FILES_NAME_PATTERN = /^files(?:_\d{3,6})?$/;

const STORED_NAME = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

export type FilesPart = {
  file: string;
  sha256: string;
  bytes: number;
  /** How many stored files the part holds. */
  count: number;
};

export type FilesEntry = { count: number; parts: FilesPart[]; durationMs: number };

/** The stored files of a directory by name; files_unreadable when it cannot be read. */
async function storedNames(directory: string): Promise<string[]> {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && STORED_NAME.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch {
    throw new BackupError("files_unreadable");
  }
}

/** Refuses a directory that cannot be read, before anything is started. */
export async function requireFilesDirectory(directory: string): Promise<void> {
  await storedNames(directory);
}

async function partsOf(directory: string, limit: number): Promise<string[][]> {
  const parts: string[][] = [];
  let size = 0;
  for (const name of await storedNames(directory)) {
    const bytes = await stat(join(directory, name)).then(
      (found) => found.size,
      () => {
        throw new BackupError("files_unreadable");
      },
    );
    const open = parts.at(-1);
    if (open === undefined || size + bytes > limit) {
      parts.push([name]);
      size = bytes;
    } else {
      open.push(name);
      size += bytes;
    }
  }
  return parts;
}

/** Encrypts the files of `directory` into the parts of the set `setDir`. */
export async function dumpStoredFiles(options: {
  directory: string;
  setDir: string;
  encryptor: Encryptor;
  launch: Launch;
  clock: () => number;
  partBytes?: number | undefined;
}): Promise<FilesEntry> {
  const { directory, setDir, encryptor, launch, clock } = options;
  const started = clock();
  const parts: FilesPart[] = [];
  for (const names of await partsOf(directory, options.partBytes ?? FILES_PART_BYTES)) {
    const file = `files_${String(parts.length + 1).padStart(3, "0")}.dump.age`;
    const child = launch(
      "tar",
      ["--create", "--file=-", `--directory=${directory}`, "--null", "--files-from=-"],
      {},
    );
    // A tar that stops early fails by its exit code, not by this pipe.
    child.stdin?.on("error", () => {});
    child.stdin?.end(names.map((name) => `${name}\0`).join(""));
    const digest = await encryptOutput(child, encryptor, join(setDir, file), "files_dump_failed");
    parts.push({ file, ...digest, count: names.length });
  }
  return {
    count: parts.reduce((sum, part) => sum + part.count, 0),
    parts,
    durationMs: Math.max(0, Math.round(clock() - started)),
  };
}

/**
 * Restores the files of a set into `directory`, which must be empty or not
 * there yet. Every part is checked against the manifest before the first one
 * is opened; after a failure nothing of the restore stays.
 */
export async function restoreStoredFiles(options: {
  set: string;
  files: FilesEntry;
  directory: string;
  encryptor: Encryptor;
  launch: Launch;
  clock?: (() => number) | undefined;
}): Promise<{ count: number; durationMs: number }> {
  const { set, files, directory, encryptor, launch } = options;
  const clock = options.clock ?? (() => performance.now());
  const started = clock();
  const present = await mkdir(directory, { recursive: true, mode: 0o700 }).then(
    () => readdir(directory),
    () => null,
  );
  if (present === null || present.length > 0) throw new BackupError("files_target_not_empty");
  for (const part of files.parts) await checkDigest(join(set, part.file), part);
  try {
    for (const part of files.parts) {
      const child = launch(
        "tar",
        ["--extract", "--file=-", `--directory=${directory}`, "--no-same-owner"],
        {},
      );
      await decryptInto(child, encryptor, join(set, part.file), "files_restore_failed");
    }
    const names = await readdir(directory);
    for (const name of names) {
      const regular = STORED_NAME.test(name) && (await lstat(join(directory, name))).isFile();
      if (!regular) throw new BackupError("files_restore_failed");
    }
    if (names.length !== files.count) throw new BackupError("files_restore_failed");
  } catch (error) {
    for (const name of await readdir(directory)) {
      await rm(join(directory, name), { recursive: true, force: true });
    }
    throw error instanceof BackupError ? error : new BackupError("files_restore_failed");
  }
  return { count: files.count, durationMs: Math.max(0, Math.round(clock() - started)) };
}
