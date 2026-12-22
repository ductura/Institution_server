import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error, type ErrorSpec, messageKeyOf } from "../schema/index.ts";
import catalog from "./error-catalog.json" with { type: "json" };
import { status } from "./status.ts";

const CapabilityStatus = Type.Union([
  Type.Literal("ok"),
  Type.Literal("nedostupno"),
  Type.Literal("nije_konfigurirano"),
]);
// Only checked capabilities are reported; a missing one was not checked.
const Capabilities = closed({
  database: Type.Optional(CapabilityStatus),
  storage: Type.Optional(CapabilityStatus),
  signing: Type.Optional(CapabilityStatus),
  queue: Type.Optional(CapabilityStatus),
});
const SemVer = (description: string) =>
  Type.String({ pattern: "^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)$", description });

export const health = defineRoute({
  id: "platform.health.get",
  method: "GET",
  path: "/api/v1/health",
  inventory: "app/api/health/route.ts",
  access: "anyone",
  summary: "Liveness: the process answers. Reads no database, session or environment.",
  request: {},
  responses: [
    {
      status: 200,
      // The summary above is the 1.2.0 text; a new summary breaks the guard (U5), so
      // the answer as it is since 1.3.0 (S-1M-a, DAN-795) is described here.
      description:
        "alive. Since 1.3.0 also the state of the main database (`state`, checked with a time limit) and the versions; never an address, a name or an error.",
      body: closed({
        // The process answers; `state` says whether the main database does.
        status: Type.Literal("ok"),
        // Deprecated: never sent since 1.3.0 (apiVersion has it); kept, as removing it breaks v1.
        version: Type.Optional(SemVer("API version, major.minor.patch")),
        // Optional in the schema only so that 1.2.0 answers stay valid; the server always sends them.
        state: Type.Optional(
          Type.Union([Type.Literal("ok"), Type.Literal("degraded")], {
            description: "degraded: the main database is not ok or did not answer in time",
          }),
        ),
        apiVersion: Type.Optional(SemVer("API version (API_VERSION)")),
        serverVersion: Type.Optional(SemVer("version of the server build")),
        minClientVersion: Type.Optional(SemVer("oldest client version this server serves")),
      }),
    },
  ],
  errors: [],
});

// Pattern only: the handler checks its answer with Value.Check, which knows no format.
const Instant = Type.String({
  pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$",
});

export const opsStatus = defineRoute({
  id: "ops.status.get",
  method: "GET",
  path: "/api/v1/ops/status",
  inventory: "app/api/ops/status/route.ts",
  // Who passes is decided before the route, by the pipeline: the network
  // (step 3), then a live session, the operator list and a confirmed second
  // factor (step 8).
  access: "signed_in",
  summary:
    "The operator's read of the state of this build: the release (additive field `release`: the release tag, the commit and the build time as the build recorded them, each null when it recorded none) next to the API version, the server version and the oldest client served. The public status (platform.status.get) never carries these. A query is 422; a network outside the list or an account that is not an operator is 403; no live session is 401.",
  request: {},
  responses: [
    {
      status: 200,
      description: "state of the build",
      body: closed({
        apiVersion: SemVer("API version (API_VERSION)"),
        serverVersion: SemVer("version of the server build"),
        minClientVersion: SemVer("oldest client version this server serves"),
        release: closed({
          tag: Type.Union([Type.String({ pattern: "^[A-Za-z0-9._-]{1,64}$" }), Type.Null()]),
          commit: Type.Union([Type.String({ pattern: "^[0-9a-f]{7,40}$" }), Type.Null()]),
          builtAt: Type.Union([Instant, Type.Null()]),
        }),
      }),
    },
  ],
  errors: [error(401, "unauthenticated"), error(403, "forbidden"), error(422, "invalid_input")],
});

const BackupInstant = Type.String({
  pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$",
});
const Count = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });

export const opsBackupsGet = defineRoute({
  id: "ops.backups.get",
  method: "GET",
  path: "/api/v1/ops/backups",
  inventory: "app/api/ops/backups/route.ts",
  // Who passes is decided before the route, by the pipeline: the network
  // (step 3), then a live session, the operator list and a confirmed second
  // factor (step 8).
  access: "signed_in",
  summary:
    "NF-O-KOPIJE-SRV: the operator's read of the backups of the databases: the last complete set (when, the size of its encrypted files in bytes, the time it took, how many databases), the state of its offsite copy (off, verified or failed), the last night that made no complete set with its reason from the closed list of the scheduler, and the last restore proof (when, whether it held, the time it took). Each part is null until it was recorded. No key, no path or address of the store and no message is ever in the answer. A query is 422; a network outside the list or an account that is not an operator is 403; no live session is 401; 404 when this server keeps no backup journal; 503 when the journal cannot be read.",
  request: {},
  responses: [
    {
      status: 200,
      description: "state of the backups",
      body: closed({
        lastSuccess: Type.Union([
          closed({
            at: BackupInstant,
            bytes: Count,
            durationMs: Count,
            databases: Count,
          }),
          Type.Null(),
        ]),
        offsite: Type.Union([
          closed({
            state: Type.Union([
              Type.Literal("off"),
              Type.Literal("verified"),
              Type.Literal("failed"),
            ]),
            at: BackupInstant,
          }),
          Type.Null(),
        ]),
        lastFailure: Type.Union([
          closed({
            at: BackupInstant,
            reason: Type.Union(
              [
                "busy",
                "settings_unavailable",
                "enabled_missing",
                "enabled_invalid",
                "disabled",
                "interval_invalid",
                "run_failed",
              ].map((reason) => Type.Literal(reason)),
            ),
          }),
          Type.Null(),
        ]),
        lastRestore: Type.Union([
          closed({ at: BackupInstant, ok: Type.Boolean(), durationMs: Count }),
          Type.Null(),
        ]),
      }),
    },
  ],
  errors: [
    error(401, "unauthenticated"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

/** The state Aplication_server sends along, echoed back unchanged. */
export const APS_SIGN_IN_STATE_PATTERN = "^[A-Za-z0-9_-]{32,128}$";

export const opsApsSignInGet = defineRoute({
  id: "ops.aps-sign-in.get",
  method: "GET",
  path: "/api/v1/ops/aps-prijava",
  inventory: "app/api/ops/aps-prijava/route.ts",
  // Who passes is decided before the route, by the pipeline: the network
  // (step 3), then a live session, the operator list and a confirmed second
  // factor (step 8); the database refuses an account that is an application
  // administrator.
  access: "signed_in",
  summary:
    "ARH-S7c: the operator's sign-in to Aplication_server. A browser navigation: the server issues a one-time code (60 seconds at most, never longer than the confirmation of the second factor, bound to the state) and answers 303 to the sign-in address of Aplication_server from its own configuration, with the code and the state in the query. Aplication_server redeems the code server to server. A missing or malformed state or another query parameter is 422; a network outside the list, an account that is not an operator, an application administrator or a second factor not confirmed in this session is 403; no live session is 401; a navigation without a session, or of a listed operator without a recent use of the security key or refused by the database, is instead answered 303 to the same configured address with error=login_required, error=second_factor_required or error=access_denied and no code; 404 when this server has no Aplication_server configured; 503 when the code cannot be kept.",
  request: { query: closed({ state: Type.String({ pattern: APS_SIGN_IN_STATE_PATTERN }) }) },
  responses: [{ status: 303, description: "to Aplication_server", headers: ["location"] }],
  errors: [
    error(401, "unauthenticated"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const ready = defineRoute({
  id: "platform.ready.get",
  method: "GET",
  path: "/api/v1/ready",
  inventory: "app/api/ready/route.ts",
  access: "anyone",
  summary: "Readiness per capability, closed words only.",
  request: {},
  responses: [
    {
      status: 200,
      description: "ready",
      body: closed({ status: Type.Literal("ready"), capabilities: Capabilities }),
    },
  ],
  errors: [
    // Two errors of one status (a oneOf): v1 keeps both bodies as they are.
    error(
      503,
      "unavailable",
      closed({ status: Type.Literal("unavailable"), capabilities: Capabilities }),
    ),
    error(503, "draining", closed({ status: Type.Literal("draining") })),
  ],
});

/**
 * The error catalogue and SHARED_ERRORS as data (DAN-928): the one file the
 * server reads here and @ductura/contracts publishes as errors/catalog.json.
 * server/http/error-catalog.ts builds ERROR_CATALOG from `errors`.
 */
export const ERROR_CATALOG_DATA: {
  readonly errors: readonly CatalogEntry[];
  readonly shared: readonly CatalogEntry[];
} = Object.freeze({ errors: frozen(catalog.errors), shared: frozen(catalog.shared) });

type CatalogEntry = { readonly status: number; readonly code: string; readonly messageKey: string };

function frozen(entries: readonly CatalogEntry[]): readonly CatalogEntry[] {
  return Object.freeze(entries.map((entry) => Object.freeze({ ...entry })));
}

/** A shared error of the data; a missing code or a key other than messageKeyOf fails at load. */
function sharedError(code: string): ErrorSpec {
  const entry = catalog.shared.find((shared) => shared.code === code);
  if (entry === undefined || entry.messageKey !== messageKeyOf(code))
    throw new Error(`error-catalog.json: shared ${code} is missing or has another key`);
  return error(entry.status, entry.code);
}

/** The answer to every /api/v1 path no route handles, for any method (app/api/[...path]). */
export const FALLBACK = {
  inventory: "app/api/[...path]/route.ts",
  error: error(404, "not_found"),
} as const;

/** The answer to a known path with a method it has no route for; `allow` names those. */
export const METHOD_NOT_ALLOWED = {
  error: error(405, "method_not_allowed"),
} as const;

/**
 * The answer of any route whose handler fails before the first byte of its
 * answer (DAN-776). Only the problem body of `internal` (S-1L.3): never the
 * message, name or stack of the error, SQL or anything else from inside the
 * server but the request id.
 */
export const INTERNAL = {
  error: sharedError("internal"),
} as const;

/**
 * The answer of the rate limit, step 4 of the pipeline, before any route
 * (S-1C.3, DAN-814; contract Ductus#1836 c.6908215789): the problem body of
 * `too_many_requests` with Retry-After in whole seconds. A route's own 429
 * codes (server/http/error-catalog.ts, ROUTE_429_CODES) stay apart.
 */
export const TOO_MANY_REQUESTS = {
  error: sharedError("too_many_requests"),
  headers: ["retry-after"],
} as const;

/**
 * The answer to a request of a session idle longer than its institution's
 * limit, default 30 minutes (SRV-1401, DAN-296, plan M1.6): the problem body
 * of `session_idle_expired`, before the route runs. Routes that need no
 * session (access anyone or identity_provider) and sign-out never give it.
 */
export const SESSION_IDLE_EXPIRED = {
  error: sharedError("session_idle_expired"),
} as const;

/**
 * The answer of a v1 route that is closed after its versioned successor took
 * its place and no supported client calls it any more (SRV-PLAN-V1-ZATVORI,
 * DAN-622: work.plan.put, replaced by work.plan.state.put). The route stays in
 * the document, so the published v1 is not changed under an older client; it
 * still answers its own 401 and 404 first (C-23: another's work is never told
 * apart), and only then the problem body of `route_retired`. Nothing is read
 * or written past that point.
 */
export const ROUTE_RETIRED = {
  error: sharedError("route_retired"),
} as const;

/**
 * Answers every route may give besides its own errors. A new status on an
 * existing route breaks v1 (breaking.ts), so openapi/v1.json publishes them
 * once, in info.description, not under each route (review on DAN-814 b).
 */
export const SHARED_ERRORS = [
  INTERNAL.error,
  TOO_MANY_REQUESTS.error,
  SESSION_IDLE_EXPIRED.error,
  ROUTE_RETIRED.error,
] as const;

/** Headers a shared error carries, by "status code" (Retry-After on the 429). */
export const SHARED_ERROR_HEADERS: Readonly<Record<string, readonly string[]>> = {
  "429 too_many_requests": TOO_MANY_REQUESTS.headers,
};

const RecordState = Type.Union([
  Type.Literal("ok"),
  Type.Literal("missing"),
  Type.Literal("invalid"),
  Type.Literal("unavailable"),
]);
const DnsName = Type.String({ maxLength: 253 });

export const opsCertificatesGet = defineRoute({
  id: "ops.certificates.get",
  method: "GET",
  path: "/api/v1/ops/certificates",
  inventory: "app/api/ops/certificates/route.ts",
  // Who passes is decided before the route, by the pipeline: the network
  // (step 3), then a live session, the operator list and a confirmed second
  // factor (step 8).
  access: "signed_in",
  summary:
    "OPR-CER-1-SRV: the operator's read, changing nothing, of the TLS certificates of the platform's public hosts and of the DNS, SPF, DKIM and DMARC records of its domain. The names are the server's own; the request takes none. A certificate is ok, expiring (warnDays days or fewer left), expired, untrusted, name_mismatch or unreachable; validTo and daysLeft are null when it did not pass validation or was not reached. A record is ok, missing (the domain publishes none), invalid or unavailable (the name server gave no answer). dns.truncated says a list has more than 32 records. One answer is kept for a minute (checkedAt says of when). A query is 422; a network outside the list or an account that is not an operator is 403; no live session is 401; 503 when the check itself fails.",
  request: {},
  responses: [
    {
      status: 200,
      description: "state of the certificates and records",
      body: closed({
        checkedAt: Instant,
        warnDays: Type.Integer({ minimum: 1, maximum: 366 }),
        certificates: Type.Array(
          closed({
            host: DnsName,
            state: Type.Union([
              Type.Literal("ok"),
              Type.Literal("expiring"),
              Type.Literal("expired"),
              Type.Literal("untrusted"),
              Type.Literal("name_mismatch"),
              Type.Literal("unreachable"),
            ]),
            validTo: Type.Union([Instant, Type.Null()]),
            daysLeft: Type.Union([
              Type.Integer({ minimum: -100_000, maximum: 100_000 }),
              Type.Null(),
            ]),
          }),
          { maxItems: 8 },
        ),
        domain: DnsName,
        dns: closed({
          state: Type.Union([
            Type.Literal("ok"),
            Type.Literal("missing"),
            Type.Literal("unavailable"),
          ]),
          addresses: Type.Array(Type.String({ maxLength: 45 }), { maxItems: 32 }),
          mail: Type.Array(
            closed({
              priority: Type.Integer({ minimum: 0, maximum: 65_535 }),
              exchange: DnsName,
            }),
            { maxItems: 32 },
          ),
          nameservers: Type.Array(DnsName, { maxItems: 32 }),
          truncated: Type.Boolean(),
        }),
        spf: closed({
          state: RecordState,
          record: Type.Union([Type.String({ maxLength: 2048 }), Type.Null()]),
        }),
        dmarc: closed({
          state: RecordState,
          policy: Type.Union([
            Type.Literal("none"),
            Type.Literal("quarantine"),
            Type.Literal("reject"),
            Type.Null(),
          ]),
        }),
        dkim: Type.Array(
          closed({
            selector: Type.String({ maxLength: 63 }),
            state: RecordState,
            keyBits: Type.Union([Type.Integer({ minimum: 1, maximum: 65_536 }), Type.Null()]),
          }),
          { maxItems: 8 },
        ),
      }),
    },
  ],
  errors: [
    error(401, "unauthenticated"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const platformRoutes = [
  health,
  ready,
  status,
  opsStatus,
  opsBackupsGet,
  opsApsSignInGet,
  opsCertificatesGet,
] as const;
