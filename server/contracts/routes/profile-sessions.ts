import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// POST-SRV-MOJE-SESIJE (owner 12. 12. 2026., Ductus#2071): the signed-in
// person sees and closes the own sessions. Until now there were only
// auth.logout.post (the calling session) and auth.logout-all.post (every
// session, the calling one included); the live view of sessions
// (sessions-live.ts) is the operator's and an administrator's, without names.
// Database: 20261223320000_profile_sessions.sql.

/** The most sessions the list holds; the session limit keeps far fewer live. */
export const PROFILE_SESSIONS_MAX = 100;

/** The rough kind of browser: a code of a closed list, never the User-Agent. */
export const SESSION_BROWSERS = [
  "chrome",
  "edge",
  "firefox",
  "safari",
  "opera",
  "other",
  "unknown",
] as const;

/** The rough kind of system: a code of a closed list. */
export const SESSION_PLATFORMS = [
  "windows",
  "macos",
  "linux",
  "android",
  "ios",
  "chromeos",
  "other",
  "unknown",
] as const;

const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** Date.toISOString of a finite instant. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });

export const OwnSession = closed({
  /** The row id of the session; never the token or its hash. */
  sessionId: Uuid,
  issuedAt: Instant,
  lastSeenAt: Instant,
  browser: literals(SESSION_BROWSERS),
  platform: literals(SESSION_PLATFORMS),
  /** True for the session this request came with, exactly once. */
  current: Type.Boolean(),
});

export const OwnSessions = closed({
  sessions: Type.Array(OwnSession, { minItems: 1, maxItems: PROFILE_SESSIONS_MAX }),
});

export const OwnSessionsClosed = closed({
  closed: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
});

const OWN =
  "Only the signed-in person's own sessions, whatever the role: another person's session is the same as none. The identity comes from the session only.";
const CLOSE =
  "A closed session is closed as a logout closes it, at once: its next request is 401. The close is recorded in the person's own action log as session_revoked, with the closed session as its subject.";

export const profileSessionsGet = defineRoute({
  id: "profile.sessions.get",
  method: "GET",
  path: "/api/v1/profile/sessions",
  inventory: "app/api/profile/sessions/route.ts",
  access: "signed_in",
  summary: `The signed-in person's live sessions (POST-SRV-MOJE-SESIJE): a session not closed, not expired and seen within the last 2 hours, the calling one first and marked current, then by last activity, at most 100. Each with its row id, issue time, last activity and the rough kind of browser (chrome, edge, firefox, safari, opera, other) and of system (windows, macos, linux, android, ios, chromeos, other), unknown while not yet noted; the kinds of the calling session are noted from its User-Agent on this read, once. Never a token, a hash, an address or a fingerprint of the browser. ${OWN} Any query is 422; a read that is not same-origin is 403.`,
  request: {},
  responses: [
    {
      status: 200,
      description: "the own live sessions, the calling one first",
      body: OwnSessions,
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const profileSessionClosePost = defineRoute({
  id: "profile.session-close.post",
  method: "POST",
  path: "/api/v1/profile/sessions/{sessionId}/close",
  inventory: "app/api/profile/sessions/[sessionId]/close/route.ts",
  access: "signed_in",
  summary: `Closes one other live session of the signed-in person, no body. ${CLOSE} The calling session is 409 conflict: it closes by auth.logout.post, which also clears the cookie. A session of another person, of another institution, one already closed or expired, an unknown and a malformed id are 404. ${OWN}`,
  request: { params: closed({ sessionId: Type.String({ minLength: 1, maxLength: 64 }) }) },
  responses: [{ status: 204, description: "closed" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const profileSessionsCloseOthersPost = defineRoute({
  id: "profile.sessions-close-others.post",
  method: "POST",
  path: "/api/v1/profile/sessions/close-others",
  inventory: "app/api/profile/sessions/close-others/route.ts",
  access: "signed_in",
  summary: `Closes every other live session of the signed-in person and never the calling one, no body; answers how many it closed, 0 when there were none. ${CLOSE} Each closed session is one record. ${OWN}`,
  request: {},
  responses: [{ status: 200, description: "how many were closed", body: OwnSessionsClosed }],
  errors: [...MUTATION_GUARD, error(401, "unauthorized"), error(503, "unavailable")],
});

export const profileSessionsRoutes = [
  profileSessionsGet,
  profileSessionClosePost,
  profileSessionsCloseOthersPost,
] as const;
