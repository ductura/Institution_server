import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// SRV-STANJE-APP (Daniel 10. 12. 2026., Ductus#2064): the application switch.
// One state for the whole system, running or stopped, with an optional
// message for the people who open the application. The entry screen of every
// client reads it without a session; only an operator switches it, always
// with a reason, and every switch is a row of the operator's log of actions
// (migration 20261221880000_app_state.sql, identity.app_state_change). The
// reason and who switched never reach the public read.
//
// The switch only records and publishes the state; what a client shows for
// "stopped" is the client's (the entry screen). The server does not refuse
// other requests while stopped (open for the owner, see the PR).

/** The two states of the application. */
export const APP_STATES = ["running", "stopped"] as const;
export type AppStateValue = (typeof APP_STATES)[number];

/** The most rows of the log one operator read carries, newest first. */
export const APP_STATE_CHANGES_PAGE = 50;
/** A reason is required: 3 to 500 characters (code points). */
export const APP_STATE_REASON_MIN = 3;
export const APP_STATE_REASON_MAX = 500;
/** A message is optional: 1 to 280 characters (code points), or null. */
export const APP_STATE_MESSAGE_MAX = 280;
/** How long one read of the state answers every caller of a web process. */
export const APP_STATE_CACHE_MS = 5_000;

const AppState = Type.Union(APP_STATES.map((state) => Type.Literal(state)));
/** Date.toISOString of a finite instant. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
// Lengths in UTF-16 units bound the schema; the handler counts code points
// and refuses control characters, white space at either end and lone
// surrogates (stanje-app-rules.ts), as the database does.
const Reason = Type.String({ minLength: 1, maxLength: APP_STATE_REASON_MAX * 2 });
const Message = Type.String({ minLength: 1, maxLength: APP_STATE_MESSAGE_MAX * 2 });

/** What anyone reads: the state, the public message, when it was set (null before any switch). */
export const PublicAppState = closed({
  state: AppState,
  message: Type.Union([Message, Type.Null()]),
  changedAt: Type.Union([Instant, Type.Null()]),
});
export type PublicAppState = Static<typeof PublicAppState>;

/** One row of the operator's log of the switch. */
export const AppStateChange = closed({
  changeId: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  state: AppState,
  message: Type.Union([Message, Type.Null()]),
  reason: Reason,
  changedAt: Instant,
  /** The internal id of the operator's account and its institution; never a name or an e-mail. */
  actorId: Uuid,
  actorInstitutionId: Uuid,
});
export type AppStateChange = Static<typeof AppStateChange>;

export const AppStateInput = closed({
  state: AppState,
  reason: Reason,
  message: Type.Optional(Type.Union([Message, Type.Null()])),
});
export type AppStateInput = Static<typeof AppStateInput>;

const STEP_8 =
  "The pipeline decides who reaches it, before the route: 403 forbidden from a network outside the list (step 3), or for an account not on the operator list of the server or without a confirmed second factor (step 8); 401 unauthenticated without a live session; the database checks the operator again and answers 403 for any other account.";

export const appStateGet = defineRoute({
  id: "platform.app-state.get",
  method: "GET",
  path: "/api/v1/app-state",
  inventory: "app/api/app-state/route.ts",
  access: "anyone",
  summary:
    "The state of the application for the entry screen of every client, without a session: running or stopped, the operator's message for the people who open it (null when there is none) and when the state was last set (null before the first switch, when the application runs). Never the reason or who switched. One read answers every caller of a web process for 5 seconds, so a switch reaches every process within that time. Any query parameter is 422; a database that does not answer is 503 and the client keeps its last answer.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the state of the application",
      body: PublicAppState,
      headers: ["cache-control"],
    },
  ],
  errors: [error(422, "invalid_input"), error(503, "unavailable")],
});

export const opsAppStateGet = defineRoute({
  id: "ops.app-state.get",
  method: "GET",
  path: "/api/v1/ops/app-state",
  inventory: "app/api/ops/app-state/route.ts",
  // Who passes is decided before the route, by the pipeline (steps 3 and 8).
  access: "operator",
  summary: `The operator's read of the application switch: the state as anyone reads it, read now and not from the cache, and the log of the switch, the newest 50 changes first, each with the state, the message, the reason, when, and the internal ids of the operator's account and its institution (never a name or an e-mail). Any query parameter is 422. ${STEP_8}`,
  request: {},
  responses: [
    {
      status: 200,
      description: "the state and the newest changes of the switch",
      body: closed({
        current: PublicAppState,
        changes: Type.Array(AppStateChange, { maxItems: APP_STATE_CHANGES_PAGE }),
      }),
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

export const opsAppStatePut = defineRoute({
  id: "ops.app-state.put",
  method: "PUT",
  path: "/api/v1/ops/app-state",
  inventory: "app/api/ops/app-state/route.ts",
  access: "operator",
  summary: `The operator switches the application, one switch for the whole system: {state, reason, message?} as application/json, at most 4096 bytes. state is running or stopped; reason is required, 3 to 500 characters, and is kept only in the operator's log, never shown to anyone else; message is optional, 1 to 280 characters or null, and is what every client shows on its entry screen. Neither may hold a control character, a lone surrogate or white space at either end (422). The same state and message as now is 409 and logs nothing. Every switch is one row of the log, appended and never changed, and also the log event operator.app_state_changed; the answer is that row. ${STEP_8}`,
  request: { contentType: "application/json", maxBodyBytes: 4096, body: AppStateInput },
  responses: [
    {
      status: 200,
      description:
        "the switch as the log keeps it. Every switch the store is asked for, a 409 too, also leaves one admin.action record of the log service (SIG-OPERATER-TRAG) with its outcome, succeeded or failed, and without the reason; that record, not an event operator.app_state_changed, is what the log service keeps",
      body: closed({ change: AppStateChange }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthenticated"),
    error(403, "forbidden"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const appStateRoutes = [appStateGet, opsAppStateGet, opsAppStatePut] as const;
