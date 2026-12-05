// Public interface of server/worker/chain-check (EVID-ULOGE-BAZE): the
// nightly check of the evidence and log chains and of the owner separation.
export {
  CHAIN_CHECK_ALARM_EVENT,
  CHAIN_CHECK_PASS_EVENT,
  CHAIN_CHECK_STALLED_EVENT,
  CHAIN_CHECK_UNAVAILABLE_EVENT,
  chainCheckSlot,
  createChainCheckWorker,
  DEFAULT_CHAIN_CHECK_INTERVAL_MS,
  DEFAULT_CHAIN_CHECK_STALL_AFTER,
  MAX_CHAIN_CHECK_INTERVAL_MS,
  MAX_CHAIN_CHECK_STALL_AFTER,
  type ChainCheckSummary,
  type ChainCheckTimers,
  type ChainCheckWorker,
  type ChainCheckWorkerDeps,
  type EvidenceChainCheckPort,
  type LogsChainCheckPort,
} from "./chain-check-worker.ts";
