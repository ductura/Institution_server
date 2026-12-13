// PRAVO-IZVOZ-STUDENT (SRV-1308 follow-up; plan M10.5; D-271 MQ02): the
// worker that runs the student data export job in passes. SRV-1308 made the
// pass (`runStudentDataExportPass`); this file is the caller it lacked in the
// worker process (server/http/worker-composition.ts builds it, D-71, D-102).
//
// Every `intervalMs`:
//
// - with a delivery channel, an origin and a storage, one pass of the job:
//   approved exports become ready packages, links past their 24 hours expire;
// - without one of them, no export is prepared (a link nobody can be handed
//   would only expire, and the person would have to ask again); the links
//   past their 24 hours still expire, and the pass writes
//   `worker.student_data_export.not_configured` with the names of what is
//   missing, never a value;
// - then, with a storage, every package older than 24 hours is removed
//   (export-recipient-v1 §6, C7 and C8: the artefact has its own deadline,
//   whether the link was used or not, and its removal never extends the link).
//
// NF-S-IZVOZ-SVE-SRV: with `own`, an origin and a storage, each pass also
// prepares the approved exports a person asked for themselves (the package of
// all their works). They need no delivery channel: the person holds the link
// already. Their count is in `ready`, their failures carry an `own_` prefix.
//
// One structured log line per pass, counts and closed reasons only, never an
// export id, a token or content.
import {
  runStudentDataExportPass,
  type StudentDataExportFailure,
  type StudentDataExportJobPort,
  type StudentDataExportLink,
  type StudentDataExportStorage,
} from "./job.ts";
import {
  runOwnStudentDataExportPass,
  type OwnStudentDataExportFailure,
  type OwnStudentDataExportJobPort,
} from "./own-job.ts";
import type { OwnWorksPackageOptions } from "./own-package.ts";
import type { StudentDataExportLabels } from "./package.ts";

/**
 * The structured log call (the shape of server/log's LogEvent, which the
 * worker composition passes). Spelled here so the package side of downloads,
 * which the PDF/A workflow follows file by file, does not pull in server/log.
 */
export type StudentDataExportLog = (
  level: "debug" | "info" | "warn" | "error",
  event: string,
  fields?: Record<string, unknown>,
) => void;

export const STUDENT_DATA_EXPORT_PASS_EVENT = "worker.student_data_export.pass";
export const STUDENT_DATA_EXPORT_NOT_CONFIGURED_EVENT = "worker.student_data_export.not_configured";
export const STUDENT_DATA_EXPORT_FAILED_EVENT = "worker.student_data_export.pass_failed";

/** How long a package is kept after it was written (export-recipient-v1 §6, D-273 MQ08). */
export const STUDENT_DATA_EXPORT_PACKAGE_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_STUDENT_DATA_EXPORT_INTERVAL_MS = 60_000;
export const MAX_STUDENT_DATA_EXPORT_INTERVAL_MS = 3_600_000;

/** The worker's side of the package storage: write a package, remove those written before a moment. */
export type StudentDataExportWorkerStorage = StudentDataExportStorage & {
  /** Removes every package written before `cutoff`; resolves with how many. */
  removeWrittenBefore(cutoff: Date): Promise<number>;
};

/** What the worker lacks to prepare exports, by name. */
export type StudentDataExportMissing = "delivery" | "origin" | "storage";

export type StudentDataExportWorkerTimers = {
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

export type StudentDataExportWorkerDeps = {
  readonly exports: StudentDataExportJobPort;
  /** Null when no directory is configured for the packages. */
  readonly storage: StudentDataExportWorkerStorage | null;
  /** The channel that hands the one-time link over; null until one is configured. */
  readonly deliver: ((link: StudentDataExportLink) => Promise<void>) | null;
  /** The configured origin of the institution (the QR of the receipt PDFs); null when unset. */
  readonly origin: string | null;
  readonly labels: StudentDataExportLabels;
  /**
   * NF-S-IZVOZ-SVE-SRV: the self exports' port and what their package needs
   * beside the origin and the receipt labels (the DOCX labels, the PDF
   * converter or null, the notice); absent: self exports are not prepared.
   */
  readonly own?: {
    readonly exports: OwnStudentDataExportJobPort;
    readonly options: Omit<OwnWorksPackageOptions, "origin" | "receiptLabels">;
  };
  readonly log: StudentDataExportLog;
  readonly now?: () => Date;
  readonly timers?: StudentDataExportWorkerTimers;
  readonly intervalMs?: number;
  /** For tests: the 32 bytes of a token. */
  readonly randomToken?: () => Uint8Array;
};

export type StudentDataExportWorkerPass = {
  readonly status: "ran" | "not_configured";
  readonly ready: number;
  readonly expired: number;
  readonly removed: number;
  readonly failures: readonly (
    StudentDataExportFailure | OwnStudentDataExportFailure | "sweep_failed"
  )[];
  readonly missing: readonly StudentDataExportMissing[];
};

export type StudentDataExportWorker = {
  /** Join a running pass or start one now. Returns null when stopped and idle. */
  runPass(): Promise<StudentDataExportWorkerPass | null>;
  /** A pass now, then a pass every `intervalMs` until `stop`. */
  start(): void;
  /** No pass is started after this; resolves once the running pass has ended. */
  stop(): Promise<void>;
};

const DEFAULT_TIMERS: StudentDataExportWorkerTimers = {
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** The fields of the pass's log line: counts and closed names only. */
export function studentDataExportPassFields(
  pass: StudentDataExportWorkerPass,
): Record<string, unknown> {
  return {
    ready: pass.ready,
    expired: pass.expired,
    removed: pass.removed,
    failures: [...pass.failures],
    missing: [...pass.missing],
  };
}

export function createStudentDataExportJobWorker(
  deps: StudentDataExportWorkerDeps,
): StudentDataExportWorker {
  const { exports, storage, deliver, origin, labels, log } = deps;
  if (typeof log !== "function") throw new TypeError("studentDataExportWorker: log is required");
  if (typeof exports?.toPrepare !== "function" || typeof exports.expire !== "function")
    throw new TypeError("studentDataExportWorker: exports is required");
  const intervalMs = deps.intervalMs ?? DEFAULT_STUDENT_DATA_EXPORT_INTERVAL_MS;
  if (
    !Number.isSafeInteger(intervalMs) ||
    intervalMs < 1 ||
    intervalMs > MAX_STUDENT_DATA_EXPORT_INTERVAL_MS
  )
    throw new RangeError("studentDataExportWorker: invalid interval");
  const now = deps.now ?? (() => new Date());
  const timers = deps.timers ?? DEFAULT_TIMERS;

  const missing: StudentDataExportMissing[] = [];
  if (deliver === null) missing.push("delivery");
  if (origin === null) missing.push("origin");
  if (storage === null) missing.push("storage");

  let running: Promise<StudentDataExportWorkerPass | null> | null = null;
  let timer: unknown = null;
  let started = false;
  let stopped = false;

  async function sweep(): Promise<StudentDataExportWorkerPass> {
    const failures: (StudentDataExportFailure | OwnStudentDataExportFailure | "sweep_failed")[] =
      [];
    let ready = 0;
    let expired = 0;
    if (deliver !== null && origin !== null && storage !== null) {
      const pass = await runStudentDataExportPass({
        exports,
        storage,
        deliver,
        origin,
        labels,
        ...(deps.randomToken === undefined ? {} : { randomToken: deps.randomToken }),
      });
      ready = pass.ready;
      expired = pass.expired;
      failures.push(...pass.failures);
    } else {
      const expiry = await exports.expire().catch(() => ({ status: "unavailable" }) as const);
      if (expiry.status === "ok") expired = expiry.expired;
      else failures.push("expire_unavailable");
    }
    if (deps.own !== undefined && origin !== null && storage !== null) {
      const own = await runOwnStudentDataExportPass({
        exports: deps.own.exports,
        storage,
        options: { ...deps.own.options, origin, receiptLabels: labels },
      });
      ready += own.ready;
      failures.push(...own.failures);
    }
    let removed = 0;
    if (storage !== null) {
      try {
        removed = await storage.removeWrittenBefore(
          new Date(now().getTime() - STUDENT_DATA_EXPORT_PACKAGE_TTL_MS),
        );
      } catch {
        failures.push("sweep_failed");
      }
    }
    return {
      status: missing.length === 0 ? "ran" : "not_configured",
      ready,
      expired,
      removed,
      failures,
      missing: [...missing],
    };
  }

  async function pass(): Promise<StudentDataExportWorkerPass | null> {
    try {
      const summary = await sweep();
      const fields = studentDataExportPassFields(summary);
      if (summary.status === "not_configured")
        log("warn", STUDENT_DATA_EXPORT_NOT_CONFIGURED_EVENT, fields);
      else
        log(
          summary.failures.length === 0 ? "info" : "warn",
          STUDENT_DATA_EXPORT_PASS_EVENT,
          fields,
        );
      return summary;
    } catch {
      // The ports answer values; this is only for a programming error.
      log("error", STUDENT_DATA_EXPORT_FAILED_EVENT, {});
      return null;
    }
  }

  function runPass(): Promise<StudentDataExportWorkerPass | null> {
    if (running === null) {
      if (stopped) return Promise.resolve(null);
      running = pass().finally(() => {
        running = null;
      });
    }
    return running;
  }

  function schedule(ms: number): void {
    if (stopped) return;
    timer = timers.setTimeout(() => {
      timer = null;
      if (stopped) return;
      void runPass().then(() => schedule(intervalMs));
    }, ms);
  }

  return {
    runPass,
    start() {
      if (started || stopped) return;
      started = true;
      schedule(0);
    },
    async stop() {
      stopped = true;
      if (timer !== null) {
        timers.clearTimeout(timer);
        timer = null;
      }
      if (running !== null) await running;
    },
  };
}
