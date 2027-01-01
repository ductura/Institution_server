// Public interface of server/evidence; other areas import only this file.
export {
  createEvidenceService,
  type EvidenceCommitDependencies,
  type EvidenceCommitRequest,
  type EvidenceCommitRequestOutcome,
  type EvidenceService,
  isRevisionResolution,
} from "./service.ts";
// The closed JSON object of an evidence body, a repeated key refused (M3.1, N-19).
export { objectKeysWritten, parseClosedJsonObject } from "./ingest/index.ts";
export {
  isReplayDocumentId,
  MAX_REPLAY_PAGE_SEGMENTS,
  readReplayPage,
  REPLAY_FORMAT,
  type ReplayPage,
  type ReplayReadResult,
  type ReplayReaderDeps,
  type ReplayResolution,
  restoreShaped,
} from "./replay.ts";
// IP-13: the same replay with the person who sent each segment.
export {
  readReplayAuthorsPage,
  type ReplayAuthorsPage,
  type ReplayAuthorsReaderDeps,
  type ReplayPerson,
  type ReplayPersonSession,
} from "./replay-authors.ts";
// SRV-9A: the versions of a work, the same page for its owner and its teacher.
export {
  answerWorkVersions,
  answerWorkVersionsSecond,
  type WorkVersionsAnswer,
} from "./versions/index.ts";
// The worker's signing of a pending receipt v2 (DAN-820, 820c); only the
// worker process builds it, over its own store and signer (D-71, D-102).
export { createSignPendingReceipt, type SignPendingReceiptDeps } from "./sign-pending-receipt.ts";
export type { PendingReceiptObjectCheck } from "./object-check.ts";
// The worker process composes these (SRV-1502, M3.2): the object check before
// a receipt is signed (DAN-301) and the sweep of every pending receipt.
export {
  createCheckPendingReceiptObject,
  type CheckPendingReceiptObjectDeps,
} from "./check-pending-receipt-object.ts";
export {
  createReconcilePendingReceipts,
  MAX_RECONCILE_BATCH,
  MAX_RECONCILE_DOMAINS,
  MAX_RECONCILE_GRACE_MS,
  type ReconcileDeps,
  type ReconcileSummary,
} from "./reconcile-pending-receipts.ts";
// What the worker does after one attempt and the loop of attempts (DAN-822-1, 822-2).
export {
  createSignPendingReceiptWithRetry,
  decideSignatureRetry,
  MAX_SIGNATURE_RETRY_ATTEMPTS,
  MAX_SIGNATURE_RETRY_DELAY_MS,
  signatureRetryDelayMs,
  type SignatureParkReason,
  type SignatureRetryDecision,
  type SignatureRetryDeps,
  type SignatureRetryPolicy,
  type SignatureRetryResult,
} from "./signature-retry.ts";
export type { PendingReceiptHold, SignPendingReceiptOutcome } from "./settle-attach.ts";
// The wire limits of the commit route, as the domain states them: http may not
// import domain (docs/server-map.md §2), so it reads them here.
export {
  DUCTUS_ASYNC_COMMIT_PROTOCOL,
  DUCTUS_PROTOCOL_VERSION,
  isClientInterruption,
  MAX_COMMIT_REQUEST_BYTES,
} from "../domain/index.ts";
// A student's submission (B-12 step 4b2, SRV-18): the request with the
// database clock, the reconstruction of that revision and the signed receipt v2.
export {
  type SubmissionBuild,
  type SubmissionDependencies,
  type SubmissionInput,
  type SubmissionOutcome,
  submitWork,
} from "./submission.ts";
// ED-OGL-6-SRV: the student's message to the mentor with a submission, normalized once.
export {
  normalizeSubmissionMessage,
  SUBMISSION_MESSAGE_MAX,
  type SubmissionMessage,
} from "./submission-message.ts";
// EVID-ZIG-PREDAJE: the RFC 3161 stamp of each submission receipt, or its gap record.
export {
  createSubmissionTimeStamping,
  decodeSubmissionTimeStamp,
  decodeSubmissionTimeStampGap,
  MAX_SUBMISSION_TIMESTAMP_GAP_RUNS,
  stampSubmissionReceipt,
  SUBMISSION_TIMESTAMP_BUDGET_MS,
  SUBMISSION_TIMESTAMP_FORMAT,
  SUBMISSION_TIMESTAMP_GAP_FORMAT,
  SUBMISSION_TIMESTAMP_GROUP,
  submissionTimeStampGapObjectHash,
  submissionTimeStampObjectHash,
  type SubmissionTimeStampAlarm,
  type SubmissionTimeStamping,
  type SubmissionTimeStamps,
} from "./submission-timestamp.ts";

// The snapshot check of the live view (B-LIVE, server/http/live.ts), as the
// domain states it: the exact JCS bytes of a valid document, at most 2 MiB.
export {
  type DocumentSnapshotVerification,
  MAX_DOCUMENT_SNAPSHOT_BYTES,
  verifyDocumentSnapshot,
} from "../domain/index.ts";

// The comparison of two versions of a work (SRV-9E): both texts reconstructed
// from the record by the replayers the caller gives, the difference by blocks.
export {
  compareStructuredSnapshots,
  compareStructuredWorkVersions,
  compareWorkVersions,
  type CompareDeps,
  type CompareEntry,
  type CompareResult,
} from "./compare/index.ts";
export { blocksOf, diffBlocks, MAX_COMPARE_BLOCKS } from "./compare/index.ts";
// ED-NOV-05-SRV: where a work repeats an earlier work of the same student.
export {
  type OwnReuseAnswer,
  type OwnReuseDeps,
  readOwnReuse,
  type ShownReusePlace,
} from "./own-reuse/index.ts";
export {
  verifyCanonicalEvidencePayloadV2,
  holdsOnlyWrittenSources,
  verifyVersionedDocumentSnapshot,
} from "../domain/index.ts";
export { verifyWorkSnapshot, workKindFields } from "./work-snapshot.ts";

// The reconstruction checkpoints the worker writes (SRV-1503, F4-PM2-R02): its
// reads of the due packages and of one chain, the per-package recorder and the
// store of the checkpoints themselves. Only the worker process composes them.
export {
  createPackageCheckpointRecorder,
  createWorkerEvidenceChainSource,
  createWorkerReconstructionCheckpointStore,
  type DuePackagesResult,
  type PackageCheckpointRecorder,
  type PackageCheckpointRecorderDeps,
  type PackagePassOutcome,
  type ReconstructionCheckpointStore,
  type WorkerEvidenceChainSource,
  type WorkerReconstructionQuery,
} from "./reconstruction/index.ts";
// F4-PM2-R01: the worker's second reconstruction of a recorded submission and
// the verdict it asks the database to keep.
export {
  runSubmissionVerdictPass,
  type SubmissionVerdictDeps,
  type SubmissionVerdictPass,
  type VerdictKeysRead,
  type VerdictQuery,
} from "./submission-verdict.ts";
// R-203: the worker signs the receipt of a submission once its record is confirmed.
export {
  runSubmissionReceiptPass,
  type SubmissionReceiptPass,
  type SubmissionReceiptPassDeps,
} from "./submission-receipt-pass.ts";
// KR-V4-SRV: the reconstruction and submission of a v1 work, for its database test.
export { decideSubmission } from "./submission-decision.ts";
export { reconstructSubmissionRecord } from "./submission-record.ts";
export { handleSubmissionRequest } from "./submission-route.ts";
// EVID-DNEVNI-ZIG: the daily checkpoint job, its time stamps and the worker's read of the log.
export {
  createWorkerEvidenceLogSource,
  DAILY_ROOT_OBJECT_GROUP,
  dailyRootJob,
  DailyRootError,
  dailyTimeStampObjectHash,
  DAY_MS,
  dayOf,
  decodeDailyTimeStamp,
  EvidenceLogSourceError,
  isCheckpointOrigin,
  type DailyRootEntriesReader,
  type DailyRootSigner,
  type DailyTimeStampAlarm,
  type DailyTimeStampOutcome,
  type DailyTimeStamper,
  type EvidenceDomainInstitution,
  type WorkerEvidenceLogSource,
} from "./daily-root/index.ts";
// SRV-DNEVNIK-NOCNA-PROVJERA: the nightly chain check of the works changed in a day
// (worker composition) and the chain check it shares with the CLI.
export {
  NIGHTLY_CHAIN_ALARM_EVENT,
  NIGHTLY_CHAIN_CHECK_JOB,
  NIGHTLY_CHAIN_PASS_EVENT,
  NightlyChainCheckError,
  nightlyChainCheckJob,
  nightlyChainCheckLogSinks,
  nightlyPartCheckJob,
  nightlyPartCheckLogSinks,
  registerNightlyChainCheck,
  registerNightlyPartCheck,
  type NightlyChain,
  type NightlyChainAlarm,
  type NightlyChainCheckDeps,
  type NightlyChainCheckSummary,
  type NightlyChainRead,
  type NightlyChainReader,
  type NightlyNextPart,
  type NightlyNextPartsReader,
  type NightlyPart,
  type NightlyPartAlarm,
  type NightlyPartCheckDeps,
  type NightlyPartRead,
  type NightlyPartReader,
  type NightlyPartSummary,
  type NightlyReceiptMismatch,
  type NightlyWorksReader,
} from "./nightly-check/index.ts";
export {
  chainStepReplayers,
  receiptBindingMismatch,
  verifyEvidenceChainSource,
  type ChainExpected,
  type ChainSource,
  type ChainStepReplayers,
} from "./chain-verify/index.ts";
// EVID-JAVNO-SIDRO: witnesses and the publication of the daily checkpoint (worker composition).
export {
  parseWitnessVerifierKey,
  witnessVerifierKey,
  type DailyAnchorAlarm,
  type DailyAnchorDeps,
  type DailyPublisherPort,
  type DailyWitnessPort,
  type WitnessKey,
} from "./daily-root/index.ts";
// EVID-KLIJENT-PROVJERA-SRV: inclusion and consistency proofs of the log (RFC 9162) and the keys.
export {
  createEvidenceLogProofs,
  dailyCheckpointDayKey,
  type EvidenceLogCheckpoint,
  type EvidenceLogConsistencyAnswer,
  type EvidenceLogInclusionAnswer,
  type EvidenceLogKeysAnswer,
  type EvidenceLogProofDeps,
  type EvidenceLogProofs,
} from "./log-proofs/index.ts";
// NF-S-EVID-IZVOZ-SRV: the owner's export of the work's evidence up to the last confirmed revision.
export {
  buildEvidenceExport,
  readEvidenceExport,
  verifyEvidenceExport,
  EVIDENCE_EXPORT_FILENAME,
  EVIDENCE_EXPORT_FILES,
  EVIDENCE_EXPORT_FORMAT,
  type EvidenceExportDeps,
  type EvidenceExportFile,
  type EvidenceExportNotice,
  type EvidenceExportResult,
  type EvidenceExportVerification,
} from "./evidence-export/index.ts";
// NF-S-TIM-DOK-SRV-2: a team's shared document, one chain with the author of each segment.
export {
  attributeChain,
  boundedPayloadReads,
  readTeamChangesPage,
  TEAM_DOCUMENT_NOTICE,
  type TeamChangesPage,
  type TeamChangesResult,
  type TeamContributionInput,
  teamDocumentParts,
  teamDocumentRecord,
  type TeamDocumentRecord,
  type TeamDocumentRow,
} from "./team-document/index.ts";
// The reconstruction of a work's chain, which a team's shared document shares with every work.
export { reconstructSubmission, type SubmissionRecord } from "./submission-reconstruction.ts";
// IP-17: the nightly check reads a chain ahead with the same rule as a submission.
export { orderedReads } from "../domain/index.ts";
