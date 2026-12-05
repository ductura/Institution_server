// Public interface of the RFC 3161 time-stamp port (ISTR-2 steps 1 and 3;
// D-72, D-209). Other areas import from here only. The worker's composition
// root passes createDailyTimeStamper to the daily checkpoint job (step 3);
// tests use it with the fake TSA and the fake CRL server only.
export { PINNED_TSA_ANCHORS, type PinnedTsaAnchor } from "./anchors.ts";
export {
  createDailyTimeStamper,
  pinnedTrustMaterial,
  type DailyTimeStampOutcome,
  type DailyTimeStamper,
} from "./daily.ts";
export {
  collectRevocation,
  crlUrlsOf,
  MAX_CRL_BYTES,
  MAX_CRL_URLS,
  type RevocationDeps,
  type RevocationMaterial,
  type RevocationOptions,
} from "./revocation.ts";
export {
  anyVerified,
  isTimeStampReply,
  MAX_CONTENT_TYPE_LENGTH,
  MAX_RESPONSE_BYTES,
  requestTimeStamp,
  stampWithAll,
  stampWithTsa,
  TIME_STAMP_QUERY,
  TIME_STAMP_REPLY,
  type TsaClientDeps,
  type TsaFetch,
  type TsaStampOutcome,
} from "./client.ts";
export {
  parseTsaConfig,
  PILOT_TSA_CONFIG,
  stampWorstCaseMs,
  SUBMISSION_TSA_CONFIG,
  TSA_CONFIG_FORMAT,
  TSA_MAX_ATTEMPTS,
  TSA_MAX_BACKOFF_MS,
  TSA_MAX_CLOCK_SKEW_MS,
  TSA_MAX_ENTRIES,
  TSA_MAX_TIMEOUT_MS,
  type TsaConfig,
  type TsaEndpoint,
} from "./config.ts";
export {
  TSA_ERROR_CODES,
  tsaError,
  tsaMessageKey,
  type TsaError,
  type TsaErrorCode,
  type TsaResult,
} from "./errors.ts";
export {
  buildTimeStampRequest,
  DIGEST_BYTES,
  newNonce,
  NONCE_BYTES,
  type RandomSource,
} from "./request.ts";
export {
  parseAnchorsPem,
  parseCertificates,
  verifyTimeStampResponse,
  type TimeStampExpectation,
  type TrustMaterial,
  type VerifiedTimeStamp,
} from "./verify.ts";
