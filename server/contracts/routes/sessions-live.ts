import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

// SRV-OP-SESIJE-UZIVO (owner 3. 12. 2026., Ductus#2063; docs/contracts/
// operator-sessions-live.md): the live view of sessions. One answer, two
// doors: the operator reads every institution through an operator path
// (/api/v1/ops, steps 3 and 8 of the pipeline: network list, operator list,
// second factor), an institution's administrator only the own institution
// (the database decides: app.institution_live_sessions). A live session is
// the state `active` of identity.session_state. A row names the session by
// its row id and the account by its internal id, never by a token, a hash,
// a name, an e-mail or an OIB.

/** The most sessions one page holds, in the order of (issuedAt, sessionId). */
export const SESSIONS_LIVE_PAGE = 100;

/**
 * The role of a session's account: the first that holds, in this order. One
 * role per session, so the counts by role add up to the total.
 */
export const SESSION_ROLES = [
  "institution_admin",
  "network_engineer",
  "mentor",
  "teacher",
  "student",
  "none",
] as const;

const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** Date.toISOString of a finite instant; the cursor is sent back exactly so. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const Count = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });

export const SessionRole = literals(SESSION_ROLES);

export const LiveSession = closed({
  /** The row id of identity.session; never the token or its hash. */
  sessionId: Uuid,
  issuedAt: Instant,
  lastSeenAt: Instant,
  /** The internal id of the account; no name, e-mail or OIB. */
  userId: Uuid,
  role: SessionRole,
  institutionId: Uuid,
});

/** The pair a page starts after: the last session of the previous full page. */
export const SessionsLiveCursor = closed({ afterIssuedAt: Instant, afterSessionId: Uuid });

export const SessionsLive = closed({
  asOf: Instant,
  total: Count,
  /** Every role once, in the order of SESSION_ROLES, 0 included. */
  byRole: Type.Array(closed({ role: SessionRole, sessions: Count }), {
    minItems: SESSION_ROLES.length,
    maxItems: SESSION_ROLES.length,
  }),
  /** Every institution with a live session, in the order of institutionId. */
  byInstitution: Type.Array(
    closed({ institutionId: Uuid, sessions: Type.Integer({ minimum: 1 }) }),
    { maxItems: 10_000 },
  ),
  sessions: Type.Array(LiveSession, { maxItems: SESSIONS_LIVE_PAGE }),
  /** The cursor of the next page when this one is full (100), else null. */
  next: Type.Union([SessionsLiveCursor, Type.Null()]),
});

export type SessionsLive = Static<typeof SessionsLive>;

const query = closed({
  afterIssuedAt: Type.Optional(Instant),
  afterSessionId: Type.Optional(Uuid),
});

const SHARED =
  "A live session is one not closed, not expired and seen within the last 2 hours (the state active of the session). The answer has asOf, the total, the count by role (institution_admin, network_engineer, mentor, teacher, student, none: the first role that holds for the account, so the counts add up to the total), the count by institution and a page of at most 100 sessions in the order of issuedAt, then sessionId: each with the session's row id, issue time, last activity, the account's internal id, its role and the institution, and never a token, a hash, a name, an e-mail or an OIB. afterIssuedAt and afterSessionId, both or neither, start the page after that pair; next is that pair of the last session when the page is full and may then lead to an empty page, null otherwise. A repeated or unknown parameter, or one of the two alone, is 422. Each read is recorded as the log event operator.sessions_viewed (who read, the scope and the size of the page).";

// KONZ-PREGLED-VIDLJIV-SRV: in the 200 description, not the summary, which
// the contract guard (server/contracts/breaking.ts) keeps fixed.
const RECORDED =
  "; the read leaves sessions_viewed action records: one for the read, and one with the subject account for each other account whose sessions the page showed, which that account sees in its own view of the log";

export const opsSessionsLiveGet = defineRoute({
  id: "ops.sessions-live.get",
  method: "GET",
  path: "/api/v1/ops/sessions/live",
  inventory: "app/api/ops/sessions/live/route.ts",
  // Who passes is decided before the route, by the pipeline: the network
  // (step 3), then a live session, the server's operator list and a
  // confirmed WebAuthn factor (step 8), which answers 503 when it cannot ask.
  access: "operator",
  summary: `The operator's live view of the sessions of every institution. ${SHARED} The pipeline decides who reaches it, before the route: 403 forbidden from a network outside the list (step 3), or for an account not on the operator list of the server or without a confirmed second factor (step 8); 401 unauthenticated without a live session.`,
  request: { query },
  responses: [
    {
      status: 200,
      description: `the live sessions of every institution, possibly none${RECORDED}`,
      body: SessionsLive,
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthenticated"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const institutionSessionsLiveGet = defineRoute({
  id: "institution.sessions-live.get",
  method: "GET",
  path: "/api/v1/institution/sessions/live",
  inventory: "app/api/institution/sessions/live/route.ts",
  access: "institution_admin",
  summary: `The live view of the sessions of the caller's institution, for its confirmed administrator. ${SHARED} Any other account, a teacher, a mentor, a student or a network engineer, is 403; without a live session 401.`,
  request: { query },
  responses: [
    {
      status: 200,
      description: `the live sessions of the caller's institution${RECORDED}`,
      body: SessionsLive,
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

export const sessionsLiveRoutes = [opsSessionsLiveGet, institutionSessionsLiveGet] as const;
