import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

/** The smallest group a published count may describe (plan P-D6). */
export const PILOT_METRICS_MIN_GROUP = 5;

// A count is 0, a multiple of five from five up (rounded down), or null when
// hidden. The schema itself refuses 1 to 4, so no answer carries a small group.
const Count = Type.Union([
  Type.Literal(0),
  Type.Integer({
    minimum: PILOT_METRICS_MIN_GROUP,
    maximum: 2_147_483_645,
    multipleOf: PILOT_METRICS_MIN_GROUP,
  }),
  Type.Null(),
]);
const Duration = Type.Union([Type.Integer({ minimum: 0, maximum: 2_147_483_647 }), Type.Null()]);

export const PilotMetrics = closed({
  asOf: Type.String({ format: "date-time", maxLength: 24 }),
  minimumGroup: Type.Literal(PILOT_METRICS_MIN_GROUP),
  submissions: closed({ recorded: Count, notRecorded: Count }),
  receipts: closed({ issued: Count, pending: Count }),
  helpRequests: closed({ total: Count, saveProblems: Count }),
  receiptTime: closed({ p50Ms: Duration, p95Ms: Duration }),
});
export type PilotMetrics = Static<typeof PilotMetrics>;

export const pilotMetricsGet = defineRoute({
  id: "ops.pilot-metrics.get",
  method: "GET",
  path: "/api/v1/ops/pilot-metrics",
  inventory: "app/api/ops/pilot-metrics/route.ts",
  access: "operator",
  summary:
    "Whole-server technical numbers of the pilot for an operator (plan P-D6): recorded submissions and requests without one, signed receipts and submissions still without one, help requests and those reporting a save problem, and the median and 95th percentile from a submission request to its signed receipt. Counted up to asOf, the start of the current day in Zagreb. No identifier, no text, no breakdown and no filter. A count from 1 to 4 is null, and so is any count derivable from the published ones by subtraction; a shown count is rounded down to a multiple of five. The durations are null below five receipts and whenever the receipt counts are hidden, and capped at 2147483647 ms.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [{ status: 200, description: "the pilot numbers", body: PilotMetrics }],
  errors: [
    error(401, "unauthenticated"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

// NF-O-POTROSNJA-SRV: the usage of one institution for an operator, per month.
const END = "(?![\\s\\S])";
/** The slug of an institution, as identity.institution.slug. */
export const INSTITUTION_USAGE_SLUG_PATTERN = `^[a-z0-9-]{2,32}${END}`;
/** A calendar month, YYYY-MM, from 2000-01 to 2099-12. */
export const INSTITUTION_USAGE_MONTH_PATTERN = `^20[0-9]{2}-(?:0[1-9]|1[0-2])${END}`;
/** The roles an institution buys seats for, in this order. */
export const INSTITUTION_USAGE_ROLES = [
  "student",
  "teacher",
  "network_engineer",
  "institution_admin",
] as const;
/** At most this many assistant providers in one answer. */
export const INSTITUTION_USAGE_MAX_PROVIDERS = 64;

const Total = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });

export const InstitutionUsage = closed({
  month: Type.String({ pattern: INSTITUTION_USAGE_MONTH_PATTERN }),
  asOf: Type.String({ format: "date-time", maxLength: 24 }),
  seats: Type.Union([
    Type.Array(
      closed({
        role: Type.Union(INSTITUTION_USAGE_ROLES.map((role) => Type.Literal(role))),
        allowed: Type.Union([Type.Integer({ minimum: 0, maximum: 1_000_000 }), Type.Null()]),
        occupied: Total,
      }),
      { minItems: INSTITUTION_USAGE_ROLES.length, maxItems: INSTITUTION_USAGE_ROLES.length },
    ),
    Type.Null(),
  ]),
  assistant: closed({
    providers: Type.Array(
      closed({
        providerId: Type.String({ pattern: `^[a-z0-9][a-z0-9-]{0,63}${END}` }),
        requests: Total,
        estimatedCostMicroEur: Total,
      }),
      { maxItems: INSTITUTION_USAGE_MAX_PROVIDERS },
    ),
    refusedRequests: Total,
  }),
  storage: closed({
    serverDatabaseBytes: Type.Union([Total, Type.Null()]),
    objectBytes: Type.Null(),
    objectSource: Type.Literal("not_available"),
  }),
});
export type InstitutionUsage = Static<typeof InstitutionUsage>;

export const institutionUsageGet = defineRoute({
  id: "ops.institution-usage.get",
  method: "GET",
  path: "/api/v1/ops/institutions/{institutionSlug}/usage",
  inventory: "app/api/ops/institutions/[institutionSlug]/usage/route.ts",
  access: "operator",
  summary:
    "The usage of one institution for an operator, for one calendar month in Europe/Zagreb (`month`, YYYY-MM; without it the current month). Only totals of the institution: seats per role (allowed, null when none were bought, and occupied by the relations in force; an account with two roles counts under both), assistant requests per provider with their estimated cost in micro-euros (the settled amount, else the open reservation; a released one costs nothing) and the refused requests, which reach no provider, and storage. Never a number per student or teacher, an identifier or a text. The month is counted up to asOf: its end, or the start of the current day in Zagreb for the current month. Seats and storage have no history: they are the state at the read, given only for the current month and null for an earlier one. serverDatabaseBytes is the size of the whole database shared by all institutions, not this institution's share; objectBytes is always null while object storage has no source (objectSource not_available). An unknown or malformed slug is 404. A month that is malformed, before 2000-01 or after the current month, and any other query, is 422. A read that is not same-origin is 403.",
  request: {
    params: closed({ institutionSlug: Type.String({ pattern: INSTITUTION_USAGE_SLUG_PATTERN }) }),
    query: closed({
      month: Type.Optional(Type.String({ pattern: INSTITUTION_USAGE_MONTH_PATTERN })),
    }),
  },
  responses: [{ status: 200, description: "the usage of the institution", body: InstitutionUsage }],
  errors: [
    error(401, "unauthenticated"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});
