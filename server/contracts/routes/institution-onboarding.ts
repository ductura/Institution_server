import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// NF-O-USTANOVE-SRV (orchestrator 6. 12. 2026., Ductus#2071): the platform
// operator brings a new institution in over /api/v1/ops (operator list and
// second factor, steps 3 and 8 of the pipeline): the institution with its
// name, AAI home organisation (hrEduPersonHomeOrg) and seats per role, its
// first administrator on the institution's written request (PRODUCT §6, D-262
// Q04) and its display mark (institution.branding.ops-put, in
// institution-branding.ts). Every change goes to the operator's log
// (audit.institution_onboarding_event, migration
// 20261223050000_institution_onboarding.sql) with the operator's account and
// the request's reference. The operator names an institution by its slug and
// reaches no content: nothing here names a course, a work or a submission.
// Since ARH-B5 the internal server-to-server route (POST
// /internal/v1/institutions) is a thin entry into the same domain function
// (identity.create_institution, migration ..._institution_registry.sql): it
// names an operator in force and a request reference, and a creation writes
// the same log row with source 'aps'. On such a row Aplication_server asserts
// who the operator is: this server saw no session of theirs, it only checked
// that the account is an operator in force. operatorSubject therefore comes
// from that operator's own sign-in and is never a fixed value from
// configuration. The operator's log shows the source of every row. The
// institutions file stays.

/** The most institutions and log entries one answer carries. */
export const INSTITUTION_ONBOARDING_PAGE = 1000;

/** What a log entry records. */
export const INSTITUTION_ONBOARDING_ACTIONS = [
  "created",
  "admin_appointed",
  "branding_set",
] as const;

const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));

/** Date.toISOString of a finite instant. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** identity.institution.slug. */
export const InstitutionSlug = Type.String({ pattern: "^[a-z0-9-]{2,32}$" });
/** One line without whitespace at its ends. */
const Line = (maxLength: number) =>
  Type.String({ minLength: 1, maxLength, pattern: "^\\S(?:.*\\S)?$" });
/**
 * The reference of the institution's written request: a register number such
 * as URBROJ-2026-0123, never a name, an e-mail or an OIB.
 */
export const RequestRef = Line(200);
/** hrEduPersonHomeOrg: a lowercase DNS name. */
const AaiHomeOrg = Type.String({
  minLength: 3,
  maxLength: 253,
  pattern: "^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$",
});
const Seats = Type.Integer({ minimum: 0, maximum: 1_000_000 });
const SlugParams = closed({ slug: Type.String({ minLength: 1, maxLength: 64 }) });

export const OpsInstitution = closed({
  slug: InstitutionSlug,
  displayName: Type.Union([Type.String({ minLength: 1, maxLength: 200 }), Type.Null()]),
  aaiHomeOrg: Type.Union([Type.String({ minLength: 1, maxLength: 253 }), Type.Null()]),
  studentSeats: Seats,
  teacherSeats: Seats,
  networkEngineerSeats: Seats,
  institutionAdminSeats: Seats,
  /** Confirmed administrators in office; a count, never a person. */
  administrators: Type.Integer({ minimum: 0 }),
  /** Whether the institution has a display mark. */
  branded: Type.Boolean(),
  createdAt: Instant,
});

export const OpsOnboardingEvent = closed({
  eventId: Uuid,
  action: literals(INSTITUTION_ONBOARDING_ACTIONS),
  slug: InstitutionSlug,
  /** The internal id of the operator's account that acted. */
  operatorId: Uuid,
  requestRef: RequestRef,
  /** The appointed administrator's internal id; null for the other actions. */
  userId: Type.Union([Uuid, Type.Null()]),
  at: Instant,
  /**
   * ops: the operator's own session; aps: Aplication_server named the operator (ARH-B5).
   * Optional only because a field added to a published response must be
   * (scripts/check-breaking.ts); this server always sends it.
   */
  source: Type.Optional(
    Type.Union([Type.Literal("ops"), Type.Literal("aps")], {
      description:
        "ops: created from the operator's own session; aps: Aplication_server named the operator. The server always sends it.",
    }),
  ),
});

export const InstitutionOnboardingEvent = closed({
  eventId: Uuid,
  action: literals(INSTITUTION_ONBOARDING_ACTIONS),
  requestRef: RequestRef,
  userId: Type.Union([Uuid, Type.Null()]),
  at: Instant,
});

export const OPERATOR_DOOR =
  "The pipeline decides who reaches it, before the route: 403 forbidden from a network outside the list (step 3), or for an account not on the operator list of the server or without a confirmed second factor (step 8); 401 unauthenticated without a live session. The database refuses any account without an operator row in force (403).";

export const opsInstitutionsGet = defineRoute({
  id: "ops.institutions.get",
  method: "GET",
  path: "/api/v1/ops/institutions",
  inventory: "app/api/ops/institutions/route.ts",
  access: "operator",
  summary: `The operator's list of institutions by slug, with what the operator set (display name, AAI home organisation, seats per role), the number of confirmed administrators in office and whether a display mark exists, and the operator's log of onboarding actions (created, admin_appointed, branding_set), newest first, each with the operator's account and the request's reference; at most 1000 of each (truncated says more exist). No person is named, only internal ids. ${OPERATOR_DOOR}`,
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the institutions and the log, possibly empty",
      body: closed({
        institutions: Type.Array(OpsInstitution, { maxItems: INSTITUTION_ONBOARDING_PAGE }),
        events: Type.Array(OpsOnboardingEvent, { maxItems: INSTITUTION_ONBOARDING_PAGE }),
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

export const OpsInstitutionInput = closed({
  slug: InstitutionSlug,
  displayName: Line(200),
  aaiHomeOrg: AaiHomeOrg,
  studentSeats: Seats,
  teacherSeats: Seats,
  networkEngineerSeats: Seats,
  institutionAdminSeats: Seats,
  requestRef: RequestRef,
});

export const opsInstitutionsPost = defineRoute({
  id: "ops.institutions.post",
  method: "POST",
  path: "/api/v1/ops/institutions",
  inventory: "app/api/ops/institutions/route.ts",
  access: "operator",
  summary: `The operator creates an institution: exactly {slug, displayName, aaiHomeOrg, studentSeats, teacherSeats, networkEngineerSeats, institutionAdminSeats, requestRef}, sent as application/json, at most 2048 bytes. aaiHomeOrg is the hrEduPersonHomeOrg of its AAI@EduHr accounts; the issuer is the server's own AAI@EduHr issuer, so the institution takes logins at once, without a restart and without a line in the institutions file. A new institution is created true and logged with the operator's account and the request's reference; the same slug with exactly the same data is created false and is not logged again; the slug with other data, or a home organisation of another institution, is 409. Anything else in the body is 422. Without the server's AAI@EduHr issuer 503. ${OPERATOR_DOOR}`,
  request: {
    contentType: "application/json",
    maxBodyBytes: 2048,
    body: OpsInstitutionInput,
  },
  responses: [
    {
      status: 200,
      description: "the institution, created now or already there with the same data",
      body: closed({ slug: InstitutionSlug, created: Type.Boolean(), createdAt: Instant }),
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
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const OpsFirstAdminInput = closed({
  /** The hrEduPersonUniqueID named in the written request; never stored in the log. */
  hrEduPersonUniqueId: Type.String({ minLength: 1, maxLength: 255, pattern: "^\\S+$" }),
  requestRef: RequestRef,
});

export const opsInstitutionAdministratorsPost = defineRoute({
  id: "ops.institution-administrators.post",
  method: "POST",
  path: "/api/v1/ops/institutions/{slug}/administrators",
  inventory: "app/api/ops/institutions/[slug]/administrators/route.ts",
  access: "operator",
  summary: `The operator appoints the first administrator of the institution on its written request (PRODUCT §6): exactly {hrEduPersonUniqueId, requestRef}, sent as application/json, at most 1024 bytes. The person must have signed in once over AAI@EduHr to this institution; an unknown slug, or an identifier without an account of this institution (an account of another institution included), is 404. Only the first: while another administrator is in office the answer is 409, since the institution's administrators appoint the others. A person already in office is appointed false and nothing is written. An appointment writes the role, its row in the trail of roles with the request's reference, and the operator's log entry; the answer names the account only by its internal id. ${OPERATOR_DOOR}`,
  request: {
    params: SlugParams,
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: OpsFirstAdminInput,
  },
  responses: [
    {
      status: 200,
      description: "the administrator, appointed now or already in office",
      body: closed({
        slug: InstitutionSlug,
        userId: Uuid,
        appointed: Type.Boolean(),
        appointedAt: Type.Union([Instant, Type.Null()]),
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
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const institutionOnboardingGet = defineRoute({
  id: "institution.onboarding.get",
  method: "GET",
  path: "/api/v1/institution/onboarding",
  inventory: "app/api/institution/onboarding/route.ts",
  access: "institution_admin",
  summary:
    "A confirmed administrator reads the operator's log of the own institution, newest first, at most 1000 (truncated says more exist): {eventId, action, requestRef, userId, at}, action created, admin_appointed or branding_set, userId the appointed administrator's internal id or null. The operator is not named. The institution comes only from the session; another institution's entries never appear. A teacher, a student and an account without a confirmed administrator role are 403; without a live session 401. No query.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the log of the own institution, possibly empty",
      body: closed({
        events: Type.Array(InstitutionOnboardingEvent, { maxItems: INSTITUTION_ONBOARDING_PAGE }),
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

export const institutionOnboardingRoutes = [
  opsInstitutionsGet,
  opsInstitutionsPost,
  opsInstitutionAdministratorsPost,
  institutionOnboardingGet,
] as const;
