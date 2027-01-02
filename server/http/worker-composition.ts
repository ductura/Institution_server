// The composition root of the worker process (F4-PM2-R01B, D-71, D-102). The
// web process (server/server.ts) never builds a worker; the process of
// server/worker-main.ts builds all nine here: the receipt signing worker, the
// reconstruction checkpoint worker, the submission verdict worker, the nightly
// chain check (EVID-ULOGE-BAZE), the daily checkpoint worker
// (EVID-DNEVNI-ZIG), the student data export worker (PRAVO-IZVOZ-STUDENT,
// SRV-1308), the retention worker (PIL-PRIJAVA-PROBLEMA-SRV: the problem
// reports' purge, over the retention login RETENTION_DATABASE_URL), the
// nightly check of the writing record (SRV-DNEVNIK-WORKER-PRAVA, IP-17: every
// work, part by part, checked as the offline CLI checks it) and the Web
// Push sender (SRV-PUSH, off until its switch and VAPID keys). Every
// port is made once over the pool of the worker's own login (WORKER_DATABASE_URL,
// a member of ductus_worker only) and the same signer and storage the web
// process is made of (evidence-deps.ts); no worker reads a key or a path from
// the environment itself.
import {
  createEvidenceChainCheck,
  createProblemReportRetention,
  createRequestKeyRetention,
  createPushQueue,
  createPendingReceiptObjectSource,
  createPendingReceiptQueue,
  createPendingReceiptStore,
  createOwnStudentDataExportWorker,
  createStudentDataExportWorker,
  closePools,
  logsChainCheck,
  createStoredFiles,
  createUnknownPrintVersionsCount,
  createWorkerChainPartStore,
  readReceiptKeys,
  retentionDatabase,
  workerDatabase,
  type RetentionPool,
} from "../database/index.ts";
import {
  createStudentDataExportJobWorker,
  localPdfConverter,
  type StudentDataExportLink,
  type StudentDataExportWorker,
} from "../downloads/index.ts";
import {
  chainStepReplayers,
  createPackageCheckpointRecorder,
  createWorkerEvidenceChainSource,
  createWorkerEvidenceLogSource,
  createWorkerReconstructionCheckpointStore,
  isCheckpointOrigin,
  nightlyPartCheckLogSinks,
  parseWitnessVerifierKey,
  registerNightlyPartCheck,
  type DailyAnchorDeps,
  type DailyRootSigner,
  type DailyTimeStamper,
} from "../evidence/index.ts";
import {
  createNotePublisher,
  createWitnessClient,
  parseAnchorConfig,
  type AnchorFetch,
} from "../external/anchor/index.ts";
import type { SigningKeyProvider } from "../external/keys/index.ts";
import {
  createEditStepsV1OnV2Replayer,
  createEditStepsV1Replayer,
  createEditStepsV3Replayer,
  createEditStepsV4Replayer,
  createEditStepsV5Replayer,
  type DayAddressedObjectStore,
} from "../external/storage/index.ts";
import {
  createDailyTimeStamper,
  pinnedTrustMaterial,
  PILOT_TSA_CONFIG,
  type TsaClientDeps,
} from "../external/tsa/index.ts";
import { logEvent, type LogEvent } from "../log/index.ts";
import { PURGE_PROBLEM_REPORTS_JOB, registerPurgeProblemReports } from "../support/index.ts";
import {
  createChainCheckWorker,
  createDailyRootWorker,
  createNightlyChainCheckWorker,
  createNightlyPartReader,
  createPrintVersionCheckWorker,
  createStoredFileCheckWorker,
  createPushWorker,
  createReceiptSigningWorker,
  createReconstructionWorker,
  createRetentionWorker,
  PURGE_REQUEST_KEYS_JOB,
  purgeRequestKeysJob,
  createSubmissionVerdictWorker,
  type ChainCheckWorker,
  type DailyRootWorker,
  type LogsChainCheckPort,
  type NightlyChainCheckWorker,
  type PushWorker,
  type ReceiptSigningWorker,
  type ReconstructionWorker,
  type RetentionJob,
  type RetentionWorker,
  type SubmissionVerdictWorker,
} from "../worker/index.ts";

import { attachmentStorage } from "./attachments/index.ts";
import { evidenceIngestDependencies, type EvidenceIngestDependencies } from "./evidence-deps.ts";
import { ownWorksExportNotice } from "./portable-record/index.ts";
import { createPushDeliver, createPushSend, pushConfigOf, type PushConfig } from "./push/index.ts";
import { RECEIPT_PDF_LABELS } from "./receipt-pdf.ts";
import { submissionTimeStampingFor } from "./submission.ts";
import {
  isStudentDataExportDirectory,
  studentDataExportDirectory,
  studentDataExportStorage,
} from "./student-data-export/index.ts";
import { PACKAGE_NOT_PRINTED_NOTICE, WORK_DOCX_LABELS } from "./work-export/index.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** The variable that names the evidence domain this worker process serves (never a request field). */
export const WORKER_EVIDENCE_DOMAIN_VARIABLE = "WORKER_EVIDENCE_DOMAIN_ID";
/** The document schemas this worker replays (domain DOCUMENT_SCHEMA_VERSION*, whose area http may not import). */
const DOCUMENT_SCHEMA_V1 = 1;
const DOCUMENT_SCHEMA_V2 = 2;
const DOCUMENT_SCHEMA_V3 = 3;
const DOCUMENT_SCHEMA_V4 = 4;
const DOCUMENT_SCHEMA_V5 = 5;
/**
 * The origin of the institution's evidence log (Ductus ADR 2026-11-02 §3 t. 3,
 * EVID-DNEVNI-ZIG). Optional: until the operator sets it the daily checkpoint
 * job does not run and every pass of its worker writes `not_configured`.
 */
export const WORKER_DAILY_ROOT_ORIGIN_VARIABLE = "WORKER_DAILY_ROOT_ORIGIN";
/**
 * EVID-JAVNO-SIDRO: where the day's checkpoint is published outside our
 * infrastructure (an https prefix), an optional bearer token for it, and the
 * witnesses as JSON `[{ "vkey": "<signed-note verifier key>", "url": "https://…" }]`.
 * All optional: the owner opens the destination, and until the URL is set
 * nothing is published and no witness is asked.
 */
export const WORKER_ANCHOR_PUBLISH_URL_VARIABLE = "WORKER_ANCHOR_PUBLISH_URL";
export const WORKER_ANCHOR_PUBLISH_TOKEN_VARIABLE = "WORKER_ANCHOR_PUBLISH_TOKEN";
export const WORKER_ANCHOR_WITNESSES_VARIABLE = "WORKER_ANCHOR_WITNESSES";
/**
 * PIL-PRIJAVA-PROBLEMA-SRV: the login of the retention jobs, a member of
 * ductus_retention only (pool `retention` in server/database/registry.ts).
 * Optional: until the operator sets it the jobs that need it do not run, and
 * the worker names them on start (`worker.retention.not_configured`).
 */
export const RETENTION_DATABASE_VARIABLE = "RETENTION_DATABASE_URL";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** What is wrong with the worker's configuration, without a value; empty for a good one. */
export function workerEnvironmentProblems(env: Env): string[] {
  const problems: string[] = [];
  const url = env.WORKER_DATABASE_URL;
  if (url === undefined || url.trim() === "") problems.push("WORKER_DATABASE_URL is not set");
  const domain = env[WORKER_EVIDENCE_DOMAIN_VARIABLE];
  if (domain === undefined || !UUID.test(domain))
    problems.push(`${WORKER_EVIDENCE_DOMAIN_VARIABLE} is not a uuid`);
  const origin = env[WORKER_DAILY_ROOT_ORIGIN_VARIABLE];
  if (origin !== undefined && !isCheckpointOrigin(origin))
    problems.push(`${WORKER_DAILY_ROOT_ORIGIN_VARIABLE} is not a checkpoint origin`);
  const anchor = anchorOf(env, fetch);
  if (anchor.status === "invalid")
    for (const problem of anchor.problems) problems.push(`anchor configuration: ${problem}`);
  // SRV-PUSH: only with the switch on; the problems name a variable, never a value.
  for (const problem of pushConfigProblems(pushConfigOf(env))) problems.push(problem);
  return problems;
}

const pushConfigProblems = (config: PushConfig): readonly string[] =>
  config.enabled ? [] : config.problems;

/**
 * The replayer of the checkpoint recorder for a work whose revision 0 declares
 * `schemaVersion` (`null` when it declares none), or `null` for a version the
 * worker does not replay, which leaves the package alone (`unsupported_document`).
 * Schema 1 (none declared counts as 1) is replayed with the v1 edit steps, as a
 * submission is (submission-record.ts); schema 2 with the v1 edit steps over
 * document v2, the one step format a work of document v2 records
 * (SRV-33B-POTROSACI; v4 §9 t. 9, SRV-33C); schema 3 with the v3 steps and
 * schema 4 with `ductus-edit-steps-v4`, the version student.work.open gives a
 * new text work (KR-V4-SRV, 20261221230000_open_work_v4.sql); schema 5 with
 * `ductus-edit-steps-v5` (ED-OGL-POPISI-SRV-2). The versions are
 * those a submission reconstructs (submission-record.ts, textReplayerOf in
 * evidence-deps.ts). The replay compares every segment's
 * recorded format with the replayer's and the first segment's
 * `initialDocumentHash` with this revision 0, so a segment of another format
 * or start is refused, never read.
 */
export function checkpointReplayerFor(schemaVersion: number | null) {
  if (schemaVersion === null || schemaVersion === DOCUMENT_SCHEMA_V1) {
    return createEditStepsV1Replayer();
  }
  if (schemaVersion === DOCUMENT_SCHEMA_V2) return createEditStepsV1OnV2Replayer();
  if (schemaVersion === DOCUMENT_SCHEMA_V3) return createEditStepsV3Replayer();
  if (schemaVersion === DOCUMENT_SCHEMA_V4) return createEditStepsV4Replayer();
  if (schemaVersion === DOCUMENT_SCHEMA_V5) return createEditStepsV5Replayer();
  return null;
}

/** The eight workers of the process and the one call that ends them and the pool. */
export type WorkerProcess = {
  readonly signing: ReceiptSigningWorker;
  readonly reconstruction: ReconstructionWorker;
  readonly verdict: SubmissionVerdictWorker;
  /** The nightly check of the evidence and log chains (EVID-ULOGE-BAZE). */
  readonly chainCheck: ChainCheckWorker;
  /** The daily checkpoint and its time stamps (EVID-DNEVNI-ZIG). */
  readonly dailyRoot: DailyRootWorker;
  /** The packages and links of the student data exports (PRAVO-IZVOZ-STUDENT, SRV-1308). */
  readonly studentDataExport: StudentDataExportWorker;
  /** The retention jobs: the problem reports' purge after 180 days (PIL-PRIJAVA-PROBLEMA-SRV). */
  readonly retention: RetentionWorker;
  /**
   * The nightly check of the writing record of every work, part by part
   * (SRV-DNEVNIK-WORKER-PRAVA, IP-17): the CLI's chain check over the worker's
   * functions for parts and the institution's storage.
   */
  readonly nightlyChainCheck: NightlyChainCheckWorker;
  /** The nightly count of submissions without a known print version (DAN-1684). */
  readonly printVersionCheck: RetentionWorker;
  /** TEH-150: the weekly check of the stored files against their recorded sums. */
  readonly storedFileCheck: RetentionWorker;
  /** The sender of Web Push (SRV-PUSH); off until the switch and the VAPID keys. */
  readonly push: PushWorker;
  /** Starts every worker: a pass now, then one every interval. */
  start(): void;
  /** No pass starts after this; resolves when the running ones ended and the pool is closed. */
  stop(): Promise<void>;
};

export type WorkerProcessOptions = {
  readonly log?: LogEvent;
  /** The signer and storage; absent is `evidenceIngestDependencies(env, repositoryRoot)`. */
  readonly evidence?: Pick<EvidenceIngestDependencies, "payloads"> & {
    readonly signer: SigningKeyProvider;
  };
  /** The pool's end on stop; absent is `closePools`. */
  readonly closeDatabase?: () => Promise<void>;
  /** The worker's database; absent is the registry's `worker` pool. */
  readonly database?: ReturnType<typeof workerDatabase>;
  /**
   * The network call, clock and wait of the TSA client; absent are the
   * platform's. Only reached with an origin set; tests pass fakes.
   */
  readonly tsaClient?: Partial<Pick<TsaClientDeps, "fetch" | "now" | "sleep">>;
  /** The network call of the anchor's publisher and witnesses; absent is the platform's. */
  readonly anchorFetch?: AnchorFetch;
  /** The network call for the time stamps of signed submission receipts; absent is the platform's. */
  readonly submissionTsaFetch?: TsaClientDeps["fetch"];
  /**
   * The logs database's chain check; absent is the reader login's
   * (LOGS_READER_DATABASE_URL) when the variable is set, otherwise none.
   */
  readonly logsChainCheck?: LogsChainCheckPort | null;
  /**
   * The configured origin of the institution (APP_ORIGIN, read by the entry
   * through server/config): the QR of the receipt PDFs in a student data
   * export. Absent or null: no export is prepared (`not_configured`).
   */
  readonly appOrigin?: string | null;
  /**
   * The channel that hands a student data export's one-time link over
   * (D-271 MQ02: the registry office hands it to the person). No channel is
   * decided yet, so absent: no export is prepared, the approved ones wait, and
   * every pass writes `not_configured` naming `delivery`.
   */
  readonly deliverStudentDataExportLink?: (link: StudentDataExportLink) => Promise<void>;
  /**
   * The pool of the retention login; absent is the registry's `retention`
   * pool when RETENTION_DATABASE_URL is set, otherwise none (null), and the
   * retention jobs do not run. Tests pass a fake.
   */
  readonly retentionDatabase?: RetentionPool | null;
  /** SRV-PUSH: the push configuration; absent is the environment's (pushConfigOf). */
  readonly push?: PushConfig;
  /** SRV-PUSH: the network call to the push services; absent is the platform's. */
  readonly pushFetch?: typeof fetch;
};

type AnchorParts =
  | { status: "off" }
  | { status: "invalid"; problems: string[] }
  | { status: "on"; anchor: Omit<DailyAnchorDeps, "alarm"> };

/** The anchor of the daily checkpoint from the environment (EVID-JAVNO-SIDRO). */
function anchorOf(env: Env, fetchPort: AnchorFetch): AnchorParts {
  const parsed = parseAnchorConfig({
    publishUrl: env[WORKER_ANCHOR_PUBLISH_URL_VARIABLE],
    publishToken: env[WORKER_ANCHOR_PUBLISH_TOKEN_VARIABLE],
    witnesses: env[WORKER_ANCHOR_WITNESSES_VARIABLE],
  });
  if (parsed.status !== "on") return parsed;
  const keys = parsed.config.witnesses.map((witness) => parseWitnessVerifierKey(witness.vkey));
  if (keys.some((key) => key === null))
    return { status: "invalid", problems: ["witness_key_invalid"] };
  return {
    status: "on",
    anchor: {
      witnesses: keys.filter((key) => key !== null),
      addCheckpoint: createWitnessClient(parsed.config.witnesses, { fetch: fetchPort }),
      publish: createNotePublisher(parsed.config, { fetch: fetchPort }),
    },
  };
}

/** The server's step replayers, as the offline CLI binds them (SERVER_CHAIN_REPLAYERS of scripts/evidence-verify). */
const NIGHTLY_CHAIN_REPLAYERS = chainStepReplayers({
  v1: createEditStepsV1Replayer,
  v1OnV2: createEditStepsV1OnV2Replayer,
  v3: createEditStepsV3Replayer,
  v4: createEditStepsV4Replayer,
  v5: createEditStepsV5Replayer,
});

/** Raised when the check itself changes: every part recorded under another version is checked again. */
const NIGHTLY_CHECK_VERSION = 1;

/** The signer, when it can also name its public key (the checkpoint is checked before it is stored). */
function dailyRootSignerOf(signer: object): DailyRootSigner | null {
  const candidate = signer as Partial<DailyRootSigner>;
  return typeof candidate.sign === "function" &&
    typeof candidate.publicVerificationKey === "function"
    ? (candidate as DailyRootSigner)
    : null;
}

/** The day-addressed side of the storage, when the configured storage has one. */
function dayAddressedOf(
  payloads: object,
): Pick<DayAddressedObjectStore, "putDayAddressed" | "readDayAddressed"> | null {
  const candidate = payloads as Partial<DayAddressedObjectStore>;
  return typeof candidate.putDayAddressed === "function" &&
    typeof candidate.readDayAddressed === "function"
    ? {
        putDayAddressed: (input) => candidate.putDayAddressed!(input),
        readDayAddressed: (input) => candidate.readDayAddressed!(input),
      }
    : null;
}

/** The pilot TSAs over the pinned roots, or null when the roots do not load. */
function dailyTimeStamperOf(
  client: Partial<Pick<TsaClientDeps, "fetch" | "now" | "sleep">>,
): DailyTimeStamper | null {
  const trust = pinnedTrustMaterial();
  if (!trust.ok) return null;
  return createDailyTimeStamper(PILOT_TSA_CONFIG, trust.value, {
    fetch: client.fetch ?? fetch,
    now: client.now ?? (() => new Date()),
    sleep: client.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
  });
}

/** The registry's retention pool, asked on every call: nothing opens before a job runs, nothing after stop. */
function lazyRetentionPool(): RetentionPool {
  return {
    query: ((...args: Parameters<RetentionPool["query"]>) =>
      (retentionDatabase().query as (...a: unknown[]) => unknown)(
        ...args,
      )) as RetentionPool["query"],
    connect: (() => retentionDatabase().connect()) as RetentionPool["connect"],
  };
}

/**
 * Builds the eight workers over one pool, one signer and one storage. Throws
 * on a configuration `workerEnvironmentProblems` names; nothing is opened
 * before `start` (the pool opens on its first statement).
 */
export function createWorkerProcess(
  env: Env,
  repositoryRoot: string,
  options: WorkerProcessOptions = {},
): WorkerProcess {
  if (workerEnvironmentProblems(env).length > 0) throw new Error("worker configuration invalid");
  const evidenceDomainId = env[WORKER_EVIDENCE_DOMAIN_VARIABLE]!;
  const log = options.log ?? logEvent;
  const db = options.database ?? workerDatabase();
  const { signer, payloads } = options.evidence ?? evidenceIngestDependencies(env, repositoryRoot);
  // One statement on the worker's connection, as the stores of evidence take it.
  const query = (text: string, values: readonly unknown[]) => db.query(text, [...values]);

  // The process has one signer for one domain: the backlog of any other domain is not its own
  // and must never reach its sweep (a foreign receipt the signer rejects would stop the sweep).
  const wholeQueue = createPendingReceiptQueue(db);
  const queue: typeof wholeQueue = {
    ...wholeQueue,
    async backlog() {
      const read = await wholeQueue.backlog();
      return read.status === "ok"
        ? { ...read, rows: read.rows.filter((row) => row.evidenceDomainId === evidenceDomainId) }
        : read;
    },
  };
  const signing = createReceiptSigningWorker({
    queue,
    store: createPendingReceiptStore(db),
    objects: createPendingReceiptObjectSource(db),
    locator: payloads,
    presence: payloads,
    signer,
    log,
  });
  const source = createWorkerEvidenceChainSource({ query, evidenceDomainId });
  const reconstruction = createReconstructionWorker({
    source,
    recorder: createPackageCheckpointRecorder<unknown>({
      source,
      payloads,
      store: createWorkerReconstructionCheckpointStore({ query, evidenceDomainId }),
      replayerFor: checkpointReplayerFor,
    }),
    log,
  });
  // The receipts this process signs get the same time stamps as those of the web process.
  const timeStamping = submissionTimeStampingFor(
    env,
    payloads,
    options.submissionTsaFetch ?? fetch,
  );
  const verdict = createSubmissionVerdictWorker({
    verdict: {
      query,
      evidenceDomainId,
      payloads,
      readKeys: async (domain) => {
        const read = await readReceiptKeys(db, domain);
        return read.status === "ok"
          ? { status: "ok", keys: [...read.keys] }
          : { status: "unavailable", reason: read.reason };
      },
    },
    receipts: { query, evidenceDomainId, signer, timeStamping },
    log,
  });

  const logsReaderSet = (env.LOGS_READER_DATABASE_URL ?? "").trim() !== "";
  const chainCheck = createChainCheckWorker({
    evidence: createEvidenceChainCheck(db),
    logs:
      options.logsChainCheck !== undefined
        ? options.logsChainCheck
        : logsReaderSet
          ? logsChainCheck
          : null,
    log,
  });

  // EVID-DNEVNI-ZIG: the daily checkpoint and its time stamps, run by this process.
  const logSource = createWorkerEvidenceLogSource({ query, evidenceDomainId });
  // EVID-JAVNO-SIDRO: off until the owner opens the destination (checked valid above).
  const anchorParts = anchorOf(env, options.anchorFetch ?? fetch);
  const dailyRoot = createDailyRootWorker({
    institution: logSource.institution,
    readEntries: logSource.readEntries,
    signer: dailyRootSignerOf(signer),
    store: dayAddressedOf(payloads),
    origin: env[WORKER_DAILY_ROOT_ORIGIN_VARIABLE] ?? null,
    stamper: dailyTimeStamperOf(options.tsaClient ?? {}),
    tsaIds: PILOT_TSA_CONFIG.tsas.map((tsa) => tsa.id),
    anchor: anchorParts.status === "on" ? anchorParts.anchor : null,
    log,
  });

  // PRAVO-IZVOZ-STUDENT: the student data export job (SRV-1308) over the worker's login and the
  // package directory the web process's download reads (DUCTURA_STUDENT_DATA_EXPORT_DIRECTORY).
  const exportDirectory = studentDataExportDirectory(env, repositoryRoot);
  const exportReads = createStudentDataExportWorker(db);
  const studentDataExport = createStudentDataExportJobWorker({
    exports: exportReads,
    storage: isStudentDataExportDirectory(exportDirectory)
      ? studentDataExportStorage(exportDirectory)
      : null,
    deliver: options.deliverStudentDataExportLink ?? null,
    origin: options.appOrigin ?? null,
    labels: RECEIPT_PDF_LABELS,
    // NF-S-IZVOZ-SVE-SRV: the exports a person asked for themselves need no delivery; the PDF
    // of each submission when the local converter is configured (as work.export-pdf.get).
    own: {
      exports: { contents: exportReads.contents, ...createOwnStudentDataExportWorker(db) },
      options: {
        docxLabels: WORK_DOCX_LABELS,
        convertPdf: localPdfConverter(env.DUCTURA_PDF_RENDERER_ORIGIN) ?? null,
        readme: ownWorksExportNotice(),
        notPrinted: PACKAGE_NOT_PRINTED_NOTICE,
        // TEH-140: the pictures, drawings and attachments the web process stored.
        files: attachmentStorage(env, repositoryRoot),
      },
    },
    log,
  });

  // PIL-PRIJAVA-PROBLEMA-SRV: the retention jobs, each registered by its own area over the
  // retention login's port. Without that login nothing is registered and the worker says so.
  const retentionPool =
    options.retentionDatabase !== undefined
      ? options.retentionDatabase
      : (env[RETENTION_DATABASE_VARIABLE] ?? "").trim() !== ""
        ? lazyRetentionPool()
        : null;
  const retentionJobs: RetentionJob[] = [];
  if (retentionPool !== null) {
    registerPurgeProblemReports(
      (job) => retentionJobs.push(job),
      createProblemReportRetention(retentionPool),
    );
    // ARH-C1: the request keys older than 24 hours, a dry run until the owner decides.
    retentionJobs.push(purgeRequestKeysJob(createRequestKeyRetention(retentionPool)));
  }
  const retention = createRetentionWorker({
    jobs: retentionJobs,
    notConfigured:
      retentionPool === null ? [PURGE_PROBLEM_REPORTS_JOB, PURGE_REQUEST_KEYS_JOB] : [],
    log,
  });

  // SRV-DNEVNIK-WORKER-PRAVA, IP-17: the nightly check of the writing record by parts, registered by its own area
  // (server/evidence/nightly-check) over the worker's reads; its alarm is a log line at level error.
  const nightlyReads = createNightlyPartReader({
    evidenceDomainId,
    store: createWorkerChainPartStore({
      db,
      evidenceDomainId,
      checkVersion: NIGHTLY_CHECK_VERSION,
    }),
    readKeys: async () => {
      const read = await readReceiptKeys(db, evidenceDomainId);
      return read.status === "ok"
        ? { status: "ok", keys: read.keys }
        : { status: "unavailable", reason: read.reason };
    },
    payloads,
  });
  const nightlyJobs: RetentionJob[] = [];
  registerNightlyPartCheck((job) => nightlyJobs.push(job), {
    evidenceDomainId,
    ...nightlyReads,
    replayers: NIGHTLY_CHAIN_REPLAYERS,
    ...nightlyPartCheckLogSinks(log),
  });
  const nightlyChainCheck = createNightlyChainCheckWorker({ job: nightlyJobs[0]!, log });
  const printVersionCheck = createPrintVersionCheckWorker({
    countUnknown: createUnknownPrintVersionsCount(db),
    log,
  });
  const storedFileCheck = createStoredFileCheckWorker({
    stored: createStoredFiles(db),
    files: attachmentStorage(env, repositoryRoot),
    log,
  });
  // SRV-PUSH: off until the owner turns the switch on with the VAPID keys in the environment.
  const pushConfig = options.push ?? pushConfigOf(env);
  const push = createPushWorker({
    queue: createPushQueue(db),
    deliver: pushConfig.enabled
      ? createPushDeliver({
          keys: pushConfig.keys,
          send: createPushSend(options.pushFetch ?? fetch),
        })
      : null,
    log,
  });

  const workers = [
    signing,
    reconstruction,
    verdict,
    chainCheck,
    dailyRoot,
    studentDataExport,
    retention,
    nightlyChainCheck,
    printVersionCheck,
    storedFileCheck,
    push,
  ] as const;
  let stopping: Promise<void> | null = null;
  return {
    signing,
    reconstruction,
    verdict,
    chainCheck,
    dailyRoot,
    studentDataExport,
    retention,
    nightlyChainCheck,
    printVersionCheck,
    storedFileCheck,
    push,
    start() {
      for (const worker of workers) worker.start();
    },
    stop() {
      stopping ??= (async () => {
        await Promise.allSettled(workers.map((worker) => worker.stop()));
        await timeStamping?.drain();
        await (options.closeDatabase ?? closePools)();
      })();
      return stopping;
    },
  };
}
