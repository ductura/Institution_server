import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";
import { RequestKeyWithoutConflict } from "./request-key.ts";

const DISALLOWED = "\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u202a-\\u202e\\u2066-\\u2069";
const INVISIBLE =
  "\\u0009-\\u000d\\u0020\\u0085\\u00a0\\u1680\\u2000-\\u200d\\u2028\\u2029\\u202f\\u205f\\u2060\\u3000\\ufeff";
const UUID = `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`;
const APP_VERSION = `^(?:(?:0|[1-9][0-9]{0,3})\\.(?:0|[1-9][0-9]{0,3})\\.(?:0|[1-9][0-9]{0,3})(?:\\+[0-9a-f]{7,40})?|[0-9a-f]{7,40})${END}`;

export const ProblemReportInput = closed({
  category: Type.Union([
    Type.Literal("technical"),
    Type.Literal("account"),
    Type.Literal("course"),
  ]),
  description: Type.String({
    pattern: `^(?=[\\s\\S]*[^${INVISIBLE}])(?:${CODE_POINT}|[^${DISALLOWED}\\uD800-\\uDFFF]){1,2000}${END}`,
  }),
  appVersion: Type.String({ pattern: APP_VERSION }),
  // SRV-ADMIN-1 (OA-7): a course report may name the course it is about, a
  // course of the reporter (student or team member); anything else is 422. A
  // report that names one reaches the teachers of that course.
  courseId: Type.Optional(Type.String({ pattern: UUID })),
});

export const problemReportsPost = defineRoute({
  id: "support.problem-reports.post",
  method: "POST",
  path: "/api/v1/problem-reports",
  inventory: "app/api/problem-reports/route.ts",
  access: "signed_in",
  summary:
    "Submit a problem report with up to 2000 Unicode code points and receive a reference. The limit is five reports per account in a sliding hour, shared with the support route.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 32 * 1024,
    body: closed({ ...ProblemReportInput.properties, requestKey: RequestKeyWithoutConflict }),
  },
  responses: [
    {
      status: 201,
      description: "recorded; the reference the user quotes",
      body: closed({ reference: Type.String({ pattern: `^PR-[0-9A-F]{10}${END}` }) }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(429, "too_many_reports"),
    error(503, "unavailable"),
  ],
});

// SRV-ADMIN-1 (NF-7 OA-7; owner decision 23. 11. 2026., item 8): the reports
// reach the people who answer them, by kind (20261215100000): technical to a
// network engineer of the institution, account to a confirmed administrator,
// course to the team of the named course (a course report naming no course to
// the administrator). The reader gets what the reporter wrote and the closed
// technical context, never who sent it. The database decides who reads what.

/** The most reports one answer carries, newest first; `truncated` says more exist. */
export const PROBLEM_REPORTS_PAGE = 500;

const ReportCategory = Type.Union([
  Type.Literal("technical"),
  Type.Literal("account"),
  Type.Literal("course"),
]);
const RoutedTo = Type.Union([
  Type.Literal("network_engineer"),
  Type.Literal("course_teacher"),
  Type.Literal("institution_admin"),
]);
const ReportStatus = Type.Union([Type.Literal("received"), Type.Literal("resolved")]);
/** Date.toISOString of a finite instant. */
const Instant = Type.String({
  pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z${END}`,
});
const Reference = Type.String({ pattern: `^PR-[0-9A-F]{10}${END}` });
const SYNC_STATE = Type.Union(
  [
    "EDITING",
    "SAVING_LOCAL",
    "LOCAL_DURABLE",
    "SYNCING",
    "SYNCED",
    "CONFLICT",
    "ERROR",
    "RECOVERY_REQUIRED",
  ].map((state) => Type.Literal(state)),
);

export const RoutedProblemReport = closed({
  reference: Reference,
  category: ReportCategory,
  /** The position through which the report reaches the reader. */
  routedTo: RoutedTo,
  courseId: Type.Union([Type.String({ pattern: UUID }), Type.Null()]),
  /** The reporter's own text, as written. */
  description: Type.String({ minLength: 1, maxLength: 4000 }),
  route: Type.Union([Type.String({ maxLength: 128 }), Type.Null()]),
  appVersion: Type.String({ pattern: APP_VERSION }),
  browser: closed({
    family: Type.Union([
      Type.Literal("chromium"),
      Type.Literal("firefox"),
      Type.Literal("safari"),
      Type.Literal("other"),
    ]),
    major: Type.Union([Type.Integer({ minimum: 0, maximum: 999 }), Type.Null()]),
  }),
  syncState: Type.Union([SYNC_STATE, Type.Null()]),
  createdAt: Instant,
  /** "received" until somebody the report reaches marks it "resolved". */
  status: ReportStatus,
  /** The last change of the state, null while it was never changed. */
  statusChangedAt: Type.Union([Instant, Type.Null()]),
  statusChangedByRole: Type.Union([RoutedTo, Type.Null()]),
  /** True when the last change was the reader's own; never a name. */
  statusChangedByMe: Type.Boolean(),
  // PIL-PRIJAVA-PROBLEMA-SRV (owner decision 11. 12. 2026.; migration
  // 20261222160000): the automatic context gains the reporter's role when
  // sending (from the session, never the request; a role, never a person) and
  // the server's API version. Both null for a report sent before they were
  // recorded. Optional, so the change is additive (server/contracts/breaking.ts).
  reporterRole: Type.Optional(
    Type.Union([
      Type.Literal("institution_admin"),
      Type.Literal("network_engineer"),
      Type.Literal("teacher"),
      Type.Literal("mentor"),
      Type.Literal("student"),
      Type.Literal("other"),
      Type.Null(),
    ]),
  ),
  apiVersion: Type.Optional(
    Type.Union([
      Type.String({
        pattern: `^(?:0|[1-9][0-9]{0,3})\\.(?:0|[1-9][0-9]{0,3})\\.(?:0|[1-9][0-9]{0,3})${END}`,
      }),
      Type.Null(),
    ]),
  ),
});

// Since OP-PRAVA-PRIJAVE a technical report reaches a confirmed administrator
// (as "institution_admin", who may change it) as well as a network engineer
// (as "network_engineer", who only reads it). The summaries are kept as they
// are, because contracts:breaking counts a changed summary as a break; the
// change of behaviour is carried by `description`, which the tool skips.
export const problemReportsGet = defineRoute({
  id: "support.problem-reports.get",
  method: "GET",
  path: "/api/v1/problem-reports",
  inventory: "app/api/problem-reports/route.ts",
  access: "signed_in",
  summary:
    "The problem reports that reach the caller, newest first, at most 500 (truncated says more exist): technical reports for a network engineer of the institution, account reports and course reports naming no course for a confirmed administrator, reports about a course for its teaching team. Each carries what the reporter wrote, the closed technical context and the state, never who sent it. An account that is none of these is 403.",
  description:
    "A technical report reaches a confirmed administrator of the institution as institution_admin, who may change its state, and a network engineer of the institution as network_engineer, who only reads it. The shape of the response is the same for both. An account that reads no reports is 403.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the reports, possibly none",
      body: closed({
        reports: Type.Array(RoutedProblemReport, { maxItems: PROBLEM_REPORTS_PAGE }),
        truncated: Type.Boolean(),
      }),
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

export const problemReportStatusPost = defineRoute({
  id: "support.problem-report-status.post",
  method: "POST",
  path: "/api/v1/problem-reports/{reference}/status",
  inventory: "app/api/problem-reports/[reference]/status/route.ts",
  access: "signed_in",
  summary:
    "Marks a report that reaches the caller received or resolved: exactly {status}, at most 256 bytes, sent as application/json. The same state again changes nothing. Every change is kept with the role of who made it. An account that reads no reports is 403; a report that does not reach the caller (another kind, course or institution, or none) is 404; a malformed reference or state is 422.",
  description:
    "A network engineer only reads: an account whose only reading position is network engineer is 403 before the reference is looked up, and so is a report that reaches the caller only as network_engineer. A technical report reaching a confirmed administrator as institution_admin may be changed. The shape of the response is unchanged.",
  request: {
    params: closed({ reference: Type.String({ minLength: 1, maxLength: 64 }) }),
    contentType: "application/json",
    maxBodyBytes: 256,
    body: closed({ status: ReportStatus }),
  },
  responses: [
    {
      status: 200,
      description: "the current state of the report",
      body: closed({
        reference: Reference,
        status: ReportStatus,
        statusChangedAt: Type.Union([Instant, Type.Null()]),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

// NF-O-PRIJAVE-SRV (Ductus#2071; orchestrator 6. 12. 2026.; migration
// 20261223500000): the operator's inbox of problem reports across every
// institution. It holds the technical reports of every institution and the
// reports an institution escalated, each with the operator's state and
// assignment. The operator reads the reference and the closed technical
// context, never the reporter's description (free text that may name a
// person), never who sent it and never the content of a work (PRODUCT §3);
// nothing in it is a share, a score, a suspicion or a ranking (PRODUCT §5).
// The inboxes of the institutions above keep their scope. The reporter reads
// the state of their own reports, the institution's and the operator's.

/** The most reports one answer of the operator's inbox carries; `truncated` says more exist. */
export const OPERATOR_PROBLEM_REPORTS_PAGE = 1000;
/** The most own reports one answer carries; `truncated` says more exist. */
export const MY_PROBLEM_REPORTS_PAGE = 500;
/** The operator's state of a report (the check of identity.operator_problem_report). */
export const OPERATOR_PROBLEM_REPORT_STATES = ["open", "in_progress", "resolved"] as const;

const OperatorState = Type.Union(OPERATOR_PROBLEM_REPORT_STATES.map((s) => Type.Literal(s)));
const Uuid = Type.String({ pattern: UUID });
const NullableInstant = Type.Union([Instant, Type.Null()]);
const NO_QUERY = Type.Object({}, { maxProperties: 0 });
const OPS_DOOR =
  "The pipeline decides who reaches it, before the route: 403 forbidden from a network outside the list (step 3), or for an account not on the operator list of the server or without a confirmed second factor (step 8); 401 unauthenticated without a live session. The database refuses any account without an operator row in force (403).";

export const OperatorProblemReport = closed({
  reference: Reference,
  /** The institution the report was sent in. */
  institutionId: Uuid,
  category: ReportCategory,
  /** When the institution passed it on; null for a technical report it did not. */
  escalatedAt: NullableInstant,
  route: Type.Union([Type.String({ maxLength: 128 }), Type.Null()]),
  appVersion: Type.String({ pattern: APP_VERSION }),
  browser: closed({
    family: Type.Union([
      Type.Literal("chromium"),
      Type.Literal("firefox"),
      Type.Literal("safari"),
      Type.Literal("other"),
    ]),
    major: Type.Union([Type.Integer({ minimum: 0, maximum: 999 }), Type.Null()]),
  }),
  syncState: Type.Union([SYNC_STATE, Type.Null()]),
  apiVersion: Type.Union([
    Type.String({
      pattern: `^(?:0|[1-9][0-9]{0,3})\\.(?:0|[1-9][0-9]{0,3})\\.(?:0|[1-9][0-9]{0,3})${END}`,
    }),
    Type.Null(),
  ]),
  createdAt: Instant,
  /** "open" until the operator changes it. */
  state: OperatorState,
  /** The internal id of the operator's account it is assigned to, or null. */
  assigneeId: Type.Union([Uuid, Type.Null()]),
  /** The operator's last change of state or assignment; null while none. */
  stateChangedAt: NullableInstant,
});

export const opsProblemReportsGet = defineRoute({
  id: "ops.problem-reports.get",
  method: "GET",
  path: "/api/v1/ops/problem-reports",
  inventory: "app/api/ops/problem-reports/route.ts",
  access: "operator",
  summary: `The operator's inbox of problem reports across every institution: every technical report and every report an institution escalated, those not resolved first, then newest first, at most ${OPERATOR_PROBLEM_REPORTS_PAGE} (truncated says more exist). Each carries the reference, the institution, the category, the closed technical context, when it was escalated, the operator's state and the operator it is assigned to; never the reporter's description, who sent it or the content of a work. A query is 422. ${OPS_DOOR}`,
  request: { query: NO_QUERY },
  responses: [
    {
      status: 200,
      description: "the inbox, possibly empty",
      body: closed({
        reports: Type.Array(OperatorProblemReport, { maxItems: OPERATOR_PROBLEM_REPORTS_PAGE }),
        truncated: Type.Boolean(),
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

export const opsProblemReportUpdatesPost = defineRoute({
  id: "ops.problem-report-updates.post",
  method: "POST",
  path: "/api/v1/ops/problem-reports/updates",
  inventory: "app/api/ops/problem-reports/updates/route.ts",
  access: "operator",
  summary: `The operator sets the state and the assignment of a report of the inbox. The body is exactly {"reference", "state", "assigneeId"}, at most 256 bytes, sent as application/json: state open, in_progress or resolved, assigneeId the internal id of an operator account in force or null for none. Anything else, an unknown field, a missing one or an assignee that is no operator is 422. A report outside the inbox (unknown, or neither technical nor escalated) is 404. The same state and assignment again change nothing (changed false). Every change is kept in the inbox's trail and in the log of the operator's actions (support_access, the report's institution). The reporter sees the new state. ${OPS_DOOR}`,
  request: {
    contentType: "application/json",
    maxBodyBytes: 256,
    body: closed({
      reference: Reference,
      state: OperatorState,
      assigneeId: Type.Union([Uuid, Type.Null()]),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the report's state and assignment now",
      body: closed({
        reference: Reference,
        institutionId: Uuid,
        state: OperatorState,
        assigneeId: Type.Union([Uuid, Type.Null()]),
        stateChangedAt: NullableInstant,
        changed: Type.Boolean(),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthenticated"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const problemReportEscalationsPost = defineRoute({
  id: "support.problem-report-escalations.post",
  method: "POST",
  path: "/api/v1/problem-reports/escalations",
  inventory: "app/api/problem-reports/escalations/route.ts",
  access: "institution_admin",
  summary:
    "A confirmed administrator passes a report of its own institution on to the operator's inbox. The body is exactly {\"reference\"}, at most 128 bytes, sent as application/json; anything else is 422. Only a report that reaches the administrator as institution_admin can be passed on; one of another institution, or one only a course team reads, is 404. An account that is no confirmed administrator is 403. A report passed on once stays so (changed false). The institution is the session's, never an input.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 128,
    body: closed({ reference: Reference }),
  },
  responses: [
    {
      status: 200,
      description: "when the report was passed on",
      body: closed({ reference: Reference, escalatedAt: Instant, changed: Type.Boolean() }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const OwnProblemReport = closed({
  reference: Reference,
  category: ReportCategory,
  createdAt: Instant,
  /** The state in the institution's inbox. */
  status: ReportStatus,
  statusChangedAt: NullableInstant,
  /** True once the institution passed it on to the operator. */
  escalated: Type.Boolean(),
  /** The operator's state; null for a report outside the operator's inbox. */
  operatorState: Type.Union([OperatorState, Type.Null()]),
  operatorStateChangedAt: NullableInstant,
});

export const myProblemReportsGet = defineRoute({
  id: "support.my-problem-reports.get",
  method: "GET",
  path: "/api/v1/me/problem-reports",
  inventory: "app/api/me/problem-reports/route.ts",
  access: "signed_in",
  summary: `The caller's own problem reports, newest first, at most ${MY_PROBLEM_REPORTS_PAGE} (truncated says more exist), each with the state in the institution's inbox and, for a report in the operator's inbox, the operator's state: every change of state shows here, never who made it and never the assignment. Never another account's report. A query is 422; without a live session 401, a cross-site read 403.`,
  request: { query: NO_QUERY },
  responses: [
    {
      status: 200,
      description: "the own reports, possibly none",
      body: closed({
        reports: Type.Array(OwnProblemReport, { maxItems: MY_PROBLEM_REPORTS_PAGE }),
        truncated: Type.Boolean(),
      }),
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
