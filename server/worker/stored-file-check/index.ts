// TEH-150: once a week the worker reads every stored file (pictures, research attachments, drawings, course
// files) and compares it with the SHA-256 recorded when it was stored. A changed or lost file is one log line at level error with the counts
// and the first storage references, so an operator can bring those files back from a backup; never a work or a person.
import { createHash } from "node:crypto";

import type { StoredFiles } from "../../database/index.ts";
import type { LogEvent } from "../../log/index.ts";
import { createRetentionWorker, type RetentionWorker } from "../retention/index.ts";

export const STORED_FILE_CHECK_JOB = "stored_files";
export const STORED_FILE_CHECK_EVENT_PREFIX = "worker.stored_file_check";
export const STORED_FILE_ALARM_EVENT = `${STORED_FILE_CHECK_EVENT_PREFIX}.alarm`;
/** How many references one report names; the counts are always whole. */
export const STORED_FILE_REFS_MAX = 20;

const WEEK_MS = 7 * 86_400_000;

export type StoredFileReport = {
  readonly checked: number;
  /** Another size or another sum than recorded. */
  readonly changed: number;
  /** Recorded, but not in the storage. */
  readonly missing: number;
  /** In the storage, perhaps, but it could not be read. */
  readonly unreadable: number;
  /** The first references that are not as recorded. */
  readonly refs: readonly string[];
};

type Files = { read(ref: string): Promise<Buffer> };

/** Compares every recorded file with the storage; one at a time, so one file is in memory. */
export async function checkStoredFiles(
  stored: StoredFiles,
  files: Files,
  signal?: AbortSignal,
): Promise<StoredFileReport> {
  const counts = { checked: 0, changed: 0, missing: 0, unreadable: 0 };
  const refs: string[] = [];
  const found = (kind: "changed" | "missing" | "unreadable", ref: string): void => {
    counts[kind] += 1;
    if (refs.length < STORED_FILE_REFS_MAX) refs.push(ref);
  };
  for await (const page of stored()) {
    for (const file of page) {
      signal?.throwIfAborted();
      counts.checked += 1;
      let bytes: Buffer;
      try {
        bytes = await files.read(file.ref);
      } catch (error) {
        found((error as { code?: unknown }).code === "ENOENT" ? "missing" : "unreadable", file.ref);
        continue;
      }
      const same =
        bytes.length === file.byteSize &&
        createHash("sha256").update(bytes).digest("hex") === file.sha256;
      if (!same) found("changed", file.ref);
    }
  }
  return { ...counts, refs };
}

export function createStoredFileCheckWorker(deps: {
  readonly stored: StoredFiles;
  readonly files: Files;
  readonly log: LogEvent;
  readonly now?: () => Date;
}): RetentionWorker {
  const { stored, files, log, now } = deps;
  const check = async (_slot: Date, signal: AbortSignal): Promise<number> => {
    // A failed read of the list is a failed run, tried again on the next wake.
    const { refs, ...counts } = await checkStoredFiles(stored, files, signal);
    if (refs.length > 0) log("error", STORED_FILE_ALARM_EVENT, { ...counts, refs });
    return counts.checked;
  };
  return createRetentionWorker({
    jobs: [
      {
        name: STORED_FILE_CHECK_JOB,
        mode: "dry-run",
        everyMs: WEEK_MS,
        candidates: check,
        execute: check,
      },
    ],
    log,
    ...(now === undefined ? {} : { now }),
    eventPrefix: STORED_FILE_CHECK_EVENT_PREFIX,
  });
}
