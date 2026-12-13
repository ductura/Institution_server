import { describe, expect, it } from "vitest";
import * as domain from "../domain/index.ts";
import * as area from "./index.ts";

describe("server/evidence public interface", () => {
  it("exports the service factory, the replay reader, the pending receipt signer, the retry decision and loop, the submission (SRV-18), the versions of a work (SRV-9A), the comparison of two versions (SRV-9E), the structured comparison for the submitted round and its fake (DAN-455), the closed body parser (M3.1), the commit resolution check and the nested key count (F4-EDI-R05-SRV B3), the object check and the sweep the worker composes (SRV-1502), the reconstruction checkpoint reads, recorder and store it composes (F4-PM2-R02), the reconstruction, decision and route of a submission for its database test (KR-V4-SRV) the evidence log proofs and the day key of a checkpoint (EVID-KLIJENT-PROVJERA-SRV) the domain's wire limits and snapshot check, the daily checkpoint job, its time stamps and the worker's read of the log (EVID-DNEVNI-ZIG), the RFC 3161 stamp of each submission receipt and its gap record (EVID-ZIG-PREDAJE), the witness key reader and writer of the public anchor (EVID-JAVNO-SIDRO), the owner's evidence export, its builder and its offline check (NF-S-EVID-IZVOZ-SRV), and the record, attribution and contribution of a team's shared document with the reconstruction they share (NF-S-TIM-DOK-SRV-2), nothing else", () => {
    expect(Object.keys(area).sort()).toEqual([
      "DAILY_ROOT_OBJECT_GROUP",
      "DAY_MS",
      "DUCTUS_ASYNC_COMMIT_PROTOCOL",
      "DUCTUS_PROTOCOL_VERSION",
      "DailyRootError",
      "EVIDENCE_EXPORT_FILENAME",
      "EVIDENCE_EXPORT_FILES",
      "EVIDENCE_EXPORT_FORMAT",
      "EvidenceLogSourceError",
      "MAX_COMMIT_REQUEST_BYTES",
      "MAX_COMPARE_BLOCKS",
      "MAX_DOCUMENT_SNAPSHOT_BYTES",
      "MAX_RECONCILE_BATCH",
      "MAX_RECONCILE_DOMAINS",
      "MAX_RECONCILE_GRACE_MS",
      "MAX_REPLAY_PAGE_SEGMENTS",
      "MAX_SIGNATURE_RETRY_ATTEMPTS",
      "MAX_SIGNATURE_RETRY_DELAY_MS",
      "MAX_SUBMISSION_TIMESTAMP_GAP_RUNS",
      "REPLAY_FORMAT",
      "SUBMISSION_TIMESTAMP_BUDGET_MS",
      "SUBMISSION_TIMESTAMP_FORMAT",
      "SUBMISSION_TIMESTAMP_GAP_FORMAT",
      "SUBMISSION_TIMESTAMP_GROUP",
      "TEAM_DOCUMENT_NOTICE",
      "answerWorkVersions",
      "attributeChain",
      "blocksOf",
      "buildEvidenceExport",
      "compareStructuredSnapshots",
      "compareStructuredWorkVersions",
      "compareWorkVersions",
      "createCheckPendingReceiptObject",
      "createEvidenceLogProofs",
      "createEvidenceService",
      "createPackageCheckpointRecorder",
      "createReconcilePendingReceipts",
      "createSignPendingReceipt",
      "createSignPendingReceiptWithRetry",
      "createSubmissionTimeStamping",
      "createWorkerEvidenceChainSource",
      "createWorkerEvidenceLogSource",
      "createWorkerReconstructionCheckpointStore",
      "dailyCheckpointDayKey",
      "dailyRootJob",
      "dailyTimeStampObjectHash",
      "dayOf",
      "decideSignatureRetry",
      "decideSubmission",
      "decodeDailyTimeStamp",
      "decodeSubmissionTimeStamp",
      "decodeSubmissionTimeStampGap",
      "diffBlocks",
      "handleSubmissionRequest",
      "isCheckpointOrigin",
      "isReplayDocumentId",
      "isRevisionResolution",
      "objectKeysWritten",
      "parseClosedJsonObject",
      "parseWitnessVerifierKey",
      "readEvidenceExport",
      "readReplayPage",
      "reconstructSubmission",
      "reconstructSubmissionRecord",
      "runSubmissionVerdictPass",
      "signatureRetryDelayMs",
      "stampSubmissionReceipt",
      "submissionTimeStampGapObjectHash",
      "submissionTimeStampObjectHash",
      "submitWork",
      "teamDocumentParts",
      "teamDocumentRecord",
      "verifyCanonicalEvidencePayloadV2",
      "verifyDocumentSnapshot",
      "verifyEvidenceExport",
      "verifyVersionedDocumentSnapshot",
      "witnessVerifierKey",
    ]);
  });

  // The contract's own number is held to the domain in
  // tests/contracts/evidence-domain.test.ts (MAX_COMMIT_BODY_BYTES).
  it("B2: http reads the domain's limits through this area, unchanged", () => {
    expect(area.MAX_COMMIT_REQUEST_BYTES).toBe(domain.MAX_COMMIT_REQUEST_BYTES);
    expect(area.DUCTUS_PROTOCOL_VERSION).toBe(domain.DUCTUS_PROTOCOL_VERSION);
    expect(area.DUCTUS_ASYNC_COMMIT_PROTOCOL).toBe(domain.DUCTUS_ASYNC_COMMIT_PROTOCOL);
    expect(area.MAX_DOCUMENT_SNAPSHOT_BYTES).toBe(domain.MAX_DOCUMENT_SNAPSHOT_BYTES);
    expect(area.verifyDocumentSnapshot).toBe(domain.verifyDocumentSnapshot);
  });
});
