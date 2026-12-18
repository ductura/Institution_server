// Public interface of identity/session: idle expiry of a session (SRV-1401)
// and the home scope of a login (IDE-F1-SRV-AAI-SCOPE).
export { homeScopeFromClaims, SCOPED_AFFILIATION_VALUES } from "./home-scope.ts";
export {
  createIdleTracker,
  DEFAULT_SESSION_IDLE_MINUTES,
  IDLE_TRACKER_CAPACITY,
  idleLimitMinutes,
  SESSION_IDLE_MAX_MINUTES,
  SESSION_IDLE_MIN_MINUTES,
  type IdleMinutesFor,
  type IdleTracker,
  type IdleVerdict,
} from "./idle.ts";
