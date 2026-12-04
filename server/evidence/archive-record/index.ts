// RFC 4998 Evidence Record of the daily checkpoint: renewal of its Archive Time
// Stamps (timestamp renewal) and of its hash algorithm (hash-tree renewal).
// Not yet mounted by the worker, as daily-root.
export {
  createEvidenceRecordRenewal,
  planEvidenceRecordRenewal,
  type EvidenceRecordAlarm,
  type EvidenceRecordFailure,
  type EvidenceRecordPolicy,
  type EvidenceRecordRenewal,
  type EvidenceRecordRenewalDeps,
  type EvidenceRecordRenewalOutcome,
  type EvidenceRecordRenewalPlan,
  type EvidenceRecordStore,
  type EvidenceRecordTimeStamper,
  type StoredEvidenceRecord,
} from "./renewal.ts";
