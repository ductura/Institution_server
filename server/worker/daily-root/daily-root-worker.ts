// EVID-DNEVNI-ZIG (SRV-1311, ISTR-2 step 3; D-72, D-93, D-209): the worker
// that runs the daily checkpoint job of server/evidence/daily-root and keeps
// watch over its time stamps. Until now the job existed but nothing ran it.
//
// - Every `intervalMs` (an hour by default) a pass runs the job for the slot
//   that started at the last midnight UTC, which closes the day before. The
//   job is idempotent: a second run of the slot finds its checkpoint stored
//   (`existing`) and reads back the stamps an earlier run stored, so it calls
//   only the TSAs still missing. Once a pass has stored the checkpoint and a
//   stamp of every configured TSA, the slot is done and later passes of the
//   same slot do not run the job again; a restart runs it once more, which
//   stores nothing new.
// - Every pass then checks that the day which began `overdueMs` (26 h) ago
//   has at least one stored, readable stamp. Stamps come once a day just after
//   midnight, so a missing one means more than 26 hours without a new stamp:
//   the pass writes the error line `worker.daily_root.time_stamp_overdue`. The
//   check reads the storage, not this process's memory, so it holds across
//   restarts and also when the job never ran (not configured, a failing
//   signer, a database that does not answer).
// - Log lines carry the day, counts and closed codes only, never an entry.
//
// The job asks nothing of the job queue's schedule (SRV-1303): its
// slot is computed here the way the schedule computes it, and every write it
// makes is to immutable, day-addressed objects, so two workers that run the
// same slot store the same bytes once.
import {
  DAY_MS,
  dailyRootJob,
  dailyTimeStampObjectHash,
  DailyRootError,
  DAILY_ROOT_OBJECT_GROUP,
  dayOf,
  decodeDailyTimeStamp,
  EvidenceLogSourceError,
  type DailyAnchorAlarm,
  type DailyAnchorDeps,
  type DailyRootEntriesReader,
  type DailyRootSigner,
  type DailyTimeStampAlarm,
  type DailyTimeStamper,
  type EvidenceDomainInstitution,
} from "../../evidence/index.ts";
import type { DayAddressedObjectStore } from "../../external/storage/index.ts";
import type { LogEvent } from "../../log/index.ts";

/** One line per pass that ran the job. */
export const DAILY_ROOT_PASS_EVENT = "worker.daily_root.pass";
/** The job of the slot failed; the code is closed. The next pass runs it again. */
export const DAILY_ROOT_FAILED_EVENT = "worker.daily_root.pass_failed";
/** A part the job needs is not configured: the job does not run. */
export const DAILY_ROOT_NOT_CONFIGURED_EVENT = "worker.daily_root.not_configured";
/** A TSA gave no valid stamp of the day (the job's own alarm). */
export const DAILY_ROOT_TIME_STAMP_ALARM_EVENT = "worker.daily_root.time_stamp_alarm";
/** The publication or a witness of the day's checkpoint failed (EVID-JAVNO-SIDRO). */
export const DAILY_ROOT_ANCHOR_ALARM_EVENT = "worker.daily_root.anchor_alarm";
/** No stored stamp of the day that began `overdueMs` ago. */
export const DAILY_ROOT_OVERDUE_EVENT = "worker.daily_root.time_stamp_overdue";
/** The storage did not answer the overdue check. */
export const DAILY_ROOT_OVERDUE_UNKNOWN_EVENT = "worker.daily_root.time_stamp_check_unavailable";

export const MAX_DAILY_ROOT_INTERVAL_MS = DAY_MS;
/** A stamp a day plus two hours of grace: the owner's bound for a missing stamp. */
export const DAILY_ROOT_OVERDUE_MS = 26 * 3_600_000;

export type DailyRootWorkerConfig = {
  /** Pause between the end of one pass and the start of the next. */
  intervalMs: number;
  /** How long without a new stamp is an alarm. */
  overdueMs: number;
};

export const DEFAULT_DAILY_ROOT_WORKER_CONFIG: Readonly<DailyRootWorkerConfig> = Object.freeze({
  intervalMs: 3_600_000,
  overdueMs: DAILY_ROOT_OVERDUE_MS,
});

export type DailyRootWorkerTimers = {
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

export type DailyRootWorkerDeps = {
  /** The institution of the worker's evidence domain (createWorkerEvidenceLogSource). */
  institution: () => Promise<EvidenceDomainInstitution>;
  /** The entries of the log (createWorkerEvidenceLogSource). */
  readEntries: DailyRootEntriesReader;
  /** The key that signs the checkpoint note; null when the process has none that can name its key. */
  signer: DailyRootSigner | null;
  /** Day-addressed storage of checkpoints, stamps and gaps; null when not configured. */
  store: Pick<DayAddressedObjectStore, "putDayAddressed" | "readDayAddressed"> | null;
  /** The origin of the institution's log (ADR §3 t. 3); null until the operator sets one. */
  origin: string | null;
  /** createDailyTimeStamper of external/tsa; null when its trust material does not load. */
  stamper: DailyTimeStamper | null;
  /** The ids of the configured TSAs, in configuration order. */
  tsaIds: readonly string[];
  /**
   * Witnesses and the publication outside our infrastructure (EVID-JAVNO-SIDRO),
   * without its alarm (the worker logs it); null or absent until the owner
   * opens the destination.
   */
  anchor?: Omit<DailyAnchorDeps, "alarm"> | null;
  log: LogEvent;
  now?: () => Date;
  timers?: DailyRootWorkerTimers;
  config?: Partial<DailyRootWorkerConfig>;
};

export type DailyRootPassSummary = {
  /** The day the slot closes. */
  day: string;
  /** ran: the job ran; done: the slot was already done; not_configured; failed. */
  job: "ran" | "done" | "not_configured" | "failed";
  /** The tree size the job stored, when it ran. */
  treeSize: number | null;
  /** Whether every configured TSA has a stamp of the day after this pass. */
  stamped: boolean;
  /** The day the overdue check looked at. */
  checkedDay: string;
  /** ok: a stamp of `checkedDay` is stored; overdue: none is; unknown: the check could not read. */
  overdue: "ok" | "overdue" | "unknown";
};

export type DailyRootWorker = {
  /** Join a running pass or start one now. Returns null when stopped and idle. */
  runPass(): Promise<DailyRootPassSummary | null>;
  /** A pass now, then a pass every `intervalMs` until `stop`. */
  start(): void;
  /** No pass starts after this; the running one is asked to end and awaited. */
  stop(): Promise<void>;
};

const inRange = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;

function checkedConfig(given: Partial<DailyRootWorkerConfig> | undefined): DailyRootWorkerConfig {
  const config = { ...DEFAULT_DAILY_ROOT_WORKER_CONFIG, ...given };
  if (
    !inRange(config.intervalMs, 1, MAX_DAILY_ROOT_INTERVAL_MS) ||
    !inRange(config.overdueMs, DAY_MS, 7 * DAY_MS)
  )
    throw new RangeError("dailyRootWorker: invalid config");
  return config;
}

const DEFAULT_TIMERS: DailyRootWorkerTimers = {
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const CODE = /^[a-z][a-z0-9_]{0,39}$/u;

/** The closed code of a failed run; never a message of a driver or a TSA. */
function codeOf(thrown: unknown): string {
  try {
    if (thrown instanceof DailyRootError || thrown instanceof EvidenceLogSourceError)
      return CODE.test(thrown.code) ? thrown.code : "job_threw";
  } catch {
    // A getter that throws.
  }
  return "job_threw";
}

/**
 * The daily checkpoint worker over the worker's own ports (D-71, D-102). The
 * web process never builds it.
 */
export function createDailyRootWorker(deps: DailyRootWorkerDeps): DailyRootWorker {
  const { log } = deps;
  if (typeof log !== "function") throw new TypeError("dailyRootWorker: log is required");
  if (typeof deps.institution !== "function" || typeof deps.readEntries !== "function")
    throw new TypeError("dailyRootWorker: log source is required");
  const config = checkedConfig(deps.config);
  const timers = deps.timers ?? DEFAULT_TIMERS;
  const now = deps.now ?? (() => new Date());

  const abort = new AbortController();
  let doneSlot: number | null = null;
  let running: Promise<DailyRootPassSummary | null> | null = null;
  let timer: unknown = null;
  let started = false;
  let stopped = false;

  /** What the job lacks, by name only: never a value. */
  function missingParts(): string[] {
    const missing: string[] = [];
    if (deps.origin === null) missing.push("origin");
    if (deps.signer === null) missing.push("signer");
    if (deps.store === null) missing.push("storage");
    if (deps.stamper === null || deps.tsaIds.length === 0) missing.push("time_stamper");
    return missing;
  }

  /** Whether a stamp of `day` from any configured TSA is stored and readable. */
  async function overdueOf(
    institutionId: string | null,
    day: string,
  ): Promise<DailyRootPassSummary["overdue"]> {
    if (institutionId === null || deps.store === null || deps.tsaIds.length === 0) return "unknown";
    let unknown = false;
    for (const tsaId of deps.tsaIds) {
      let read: Awaited<ReturnType<DayAddressedObjectStore["readDayAddressed"]>>;
      try {
        read = await deps.store.readDayAddressed({
          institutionId,
          group: DAILY_ROOT_OBJECT_GROUP,
          dayKey: dailyTimeStampObjectHash(day, tsaId),
        });
      } catch {
        unknown = true;
        continue;
      }
      if (read.status === "not_found") continue;
      if (read.status !== "found") {
        unknown = true;
        continue;
      }
      const record = decodeDailyTimeStamp(read.bytes);
      // Bytes of another day or TSA under the key are not this day's stamp.
      if (record !== null && record.day === day && record.tsaId === tsaId) return "ok";
    }
    return unknown ? "unknown" : "overdue";
  }

  async function runJob(
    institutionId: string,
    slot: number,
    day: string,
  ): Promise<Pick<DailyRootPassSummary, "job" | "treeSize" | "stamped">> {
    let incomplete = false;
    const alarm = (event: DailyTimeStampAlarm): void => {
      if (event.kind !== "revocation_missing") incomplete = true;
      log("warn", DAILY_ROOT_TIME_STAMP_ALARM_EVENT, {
        day: event.day,
        kind: event.kind,
        tsaIds: [...event.tsaIds],
        codes: [...event.codes],
      });
    };
    // A failed publication leaves the slot open, so the next pass publishes;
    // a missing witness does not (the next day's checkpoint covers this one).
    const anchorAlarm = (event: DailyAnchorAlarm): void => {
      if (event.kind === "publication_failed") incomplete = true;
      log("warn", DAILY_ROOT_ANCHOR_ALARM_EVENT, {
        day: event.day,
        kind: event.kind,
        witnesses: [...event.witnesses],
        codes: [...event.codes],
      });
    };
    const job = dailyRootJob({
      institutionId,
      origin: deps.origin!,
      readEntries: deps.readEntries,
      signer: deps.signer!,
      store: deps.store!,
      timeStamps: { stamper: deps.stamper!, tsaIds: deps.tsaIds, alarm },
      anchor: deps.anchor ? { ...deps.anchor, alarm: anchorAlarm } : null,
    });
    try {
      const treeSize = await job.execute(new Date(slot), abort.signal);
      // An aborted run stores no gap and raises no alarm: it is not done.
      if (!incomplete && !abort.signal.aborted) doneSlot = slot;
      log(incomplete ? "warn" : "info", DAILY_ROOT_PASS_EVENT, {
        day,
        treeSize,
        stamped: !incomplete,
      });
      return { job: "ran", treeSize, stamped: !incomplete && !abort.signal.aborted };
    } catch (thrown) {
      log("error", DAILY_ROOT_FAILED_EVENT, { day, code: codeOf(thrown) });
      return { job: "failed", treeSize: null, stamped: false };
    }
  }

  async function pass(): Promise<DailyRootPassSummary> {
    const at = now().getTime();
    const slot = Math.floor(at / DAY_MS) * DAY_MS;
    const day = dayOf(slot - DAY_MS);
    const checkedDay = dayOf(at - config.overdueMs);

    let institutionId: string | null = null;
    const found = await deps
      .institution()
      .catch(() => ({ status: "unavailable", reason: "log_unavailable" }) as const);
    if (found.status === "found") institutionId = found.institutionId;

    let result: Pick<DailyRootPassSummary, "job" | "treeSize" | "stamped">;
    const missing = missingParts();
    if (doneSlot === slot) {
      result = { job: "done", treeSize: null, stamped: true };
    } else if (missing.length > 0) {
      log("warn", DAILY_ROOT_NOT_CONFIGURED_EVENT, { day, missing });
      result = { job: "not_configured", treeSize: null, stamped: false };
    } else if (institutionId === null) {
      const code =
        found.status === "none"
          ? "domain_unknown"
          : found.status === "unavailable"
            ? found.reason
            : "log_unavailable";
      log("error", DAILY_ROOT_FAILED_EVENT, { day, code });
      result = { job: "failed", treeSize: null, stamped: false };
    } else {
      result = await runJob(institutionId, slot, day);
    }

    const overdue = await overdueOf(institutionId, checkedDay);
    if (overdue === "overdue")
      log("error", DAILY_ROOT_OVERDUE_EVENT, {
        day: checkedDay,
        overdueHours: config.overdueMs / 3_600_000,
      });
    else if (overdue === "unknown")
      log("error", DAILY_ROOT_OVERDUE_UNKNOWN_EVENT, { day: checkedDay });
    return { day, ...result, checkedDay, overdue };
  }

  function runPass(): Promise<DailyRootPassSummary | null> {
    if (running === null) {
      if (stopped) return Promise.resolve(null);
      running = pass()
        .catch(() => {
          // The pass answers values; this is only for a programming error.
          log("error", DAILY_ROOT_FAILED_EVENT, { code: "pass_threw" });
          return null;
        })
        .finally(() => {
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
      void runPass().then(() => schedule(config.intervalMs));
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
      // Every TSA and CRL request of the running job ends; its stored stamps stay.
      abort.abort();
      if (running !== null) await running;
    },
  };
}
