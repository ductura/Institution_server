// Public interface of the LTI 1.3 tool side (LTI13-SRV): launch, Deep Linking,
// Assignment and Grade Services, Names and Role Provisioning. A launch never
// signs anybody in (D-09): see launch.ts.
export { Lti13Error, type Lti13ErrorCode } from "./errors.ts";
export { buildDeepLinkingResponse, type DeepLinkItem } from "./deep-linking.ts";
export {
  ATTEMPT_LIFETIME_SECONDS,
  finishLaunch,
  MESSAGE_DEEP_LINKING,
  MESSAGE_RESOURCE_LINK,
  roleOf,
  startLaunch,
  targetLinkAllowed,
  type InitiationParams,
  type InitiationResult,
  type LaunchAttempt,
  type LaunchAttemptStore,
  type LtiRole,
  type ServiceEndpoints,
  type VerifiedLaunch,
} from "./launch.ts";
export {
  createLocalSigner,
  signRs256,
  toolJwks,
  verifyRs256,
  type PlatformKeySource,
  type ToolSigner,
} from "./jws.ts";
export { createPlatformKeySource, selectPlatformKey } from "./platform-keys.ts";
export {
  AAI_IDENTITY_CLAIMS,
  assertRegistration,
  findRegistration,
  type AaiIdentityClaim,
  type PlatformRegistration,
} from "./registration.ts";
export {
  listMembers,
  postScore,
  requestAccessToken,
  SCOPE_LINEITEM,
  SCOPE_NRPS,
  SCOPE_SCORE,
  type Member,
  type ScoreInput,
  type ServiceDeps,
} from "./services.ts";
