// EVID-KLIJENT-PROVJERA-SRV: inclusion and consistency proofs of the evidence
// log (RFC 9162) and the public signing keys, for the client's own check.
export {
  evidenceLogConsistencyProof,
  MAX_CONSISTENCY_PROOF_LENGTH,
  verifyEvidenceLogConsistency,
  type EvidenceLogConsistency,
} from "./consistency.ts";
export {
  createEvidenceLogProofs,
  dailyCheckpointDayKey,
  LATEST_CHECKPOINT_LOOKBACK_DAYS,
  MAX_LOG_KEYS,
  type EvidenceLogCheckpoint,
  type EvidenceLogCheckpointReader,
  type EvidenceLogConsistencyAnswer,
  type EvidenceLogEntriesReader,
  type EvidenceLogInclusionAnswer,
  type EvidenceLogKeysAnswer,
  type EvidenceLogKeysReader,
  type EvidenceLogProofDeps,
  type EvidenceLogProofs,
  type EvidenceLogStage,
} from "./service.ts";
