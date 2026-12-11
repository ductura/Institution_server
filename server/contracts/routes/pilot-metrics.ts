import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";
import { SESSION_ROLES, SessionRole } from "./sessions-live.ts";
import { END } from "./teacher.ts";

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

// PIL-KORISTENJE-SRV (owner decision 11. 12. 2026., Ductus#2064): the basic
// usage numbers of the pilot for an institution's administrator. The same
// smallest group, rounding and cutoff as the operator's numbers above, and the
// roles of the live view of sessions (sessions-live.ts). Only counts: no
// account, course, assignment, work or text.

/** The days the active accounts cover: the complete days before asOf. */
export const USAGE_METRICS_DAYS = 28;

/** The steps of the student flow, in order. */
export const USAGE_STUDENT_STEPS = [
  "signed_in",
  "opened_assignment",
  "writing",
  "submitted",
] as const;
/** The steps of the teacher flow over the submitted works, in order. */
export const USAGE_TEACHER_STEPS = ["submitted", "reviewed", "feedback", "graded"] as const;

const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));

const flowOf = <T extends string>(steps: readonly T[]) =>
  Type.Array(
    closed({
      step: literals(steps),
      /** Units that reached this step and every step before it. */
      reached: Count,
      /** Units that reached this step and not the next; null for the last. */
      stoppedAfter: Count,
    }),
    { minItems: steps.length, maxItems: steps.length },
  );

export const InstitutionUsageMetrics = closed({
  /** Date.toISOString of the cutoff: the start of the current day in Zagreb. */
  asOf: Type.String({ pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z${END}` }),
  minimumGroup: Type.Literal(PILOT_METRICS_MIN_GROUP),
  /** Every day of the window once, oldest first; every role once a day. */
  active: Type.Array(
    closed({
      day: Type.String({ pattern: `^\\d{4}-\\d{2}-\\d{2}${END}` }),
      byRole: Type.Array(closed({ role: SessionRole, users: Count }), {
        minItems: SESSION_ROLES.length,
        maxItems: SESSION_ROLES.length,
      }),
    }),
    { minItems: USAGE_METRICS_DAYS, maxItems: USAGE_METRICS_DAYS },
  ),
  flows: closed({
    student: flowOf(USAGE_STUDENT_STEPS),
    teacher: flowOf(USAGE_TEACHER_STEPS),
  }),
});
export type InstitutionUsageMetrics = Static<typeof InstitutionUsageMetrics>;

export const institutionUsageMetricsGet = defineRoute({
  id: "institution.usage-metrics.get",
  method: "GET",
  path: "/api/v1/institution/usage-metrics",
  inventory: "app/api/institution/usage-metrics/route.ts",
  access: "institution_admin",
  summary:
    "The basic usage numbers of the pilot for the confirmed administrator of the caller's institution, aggregate only: active accounts per day and role for the 28 complete days before asOf (the start of the current day in Zagreb; an account is active on a day when one of its sessions was in use that day, and has the one role it holds now, in the order of the live view of sessions), and the steps of two flows counted up to asOf: student (signed in, opened an assignment, wrote, submitted) and teacher over the submitted works (reviewed, feedback, graded). A step counts only what reached every step before it; stoppedAfter is what reached the step and not the next (null for the last). No identifier, no text and no filter. A count from 1 to 4 is null and a shown count is rounded down to a multiple of five. Any other account is 403; without a live session 401.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [{ status: 200, description: "the usage numbers", body: InstitutionUsageMetrics }],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});
