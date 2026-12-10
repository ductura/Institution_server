import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// SRV-DOPUSTENJE-INFRA (Ductus#2064 c.7592497954; Daniel 10. 12. 2026.): the
// permission "infrastructure" opens the view of the platform's infrastructure
// (SRV-INFRA-METRIKE) to an account. It is no role and no account kind: a
// grant on an existing account that holds a network engineer appointment in
// force or is a confirmed administrator of its institution, given and revoked
// only by the platform operator (/api/v1/ops, steps 3 and 8 of the pipeline),
// and every grant and revocation is recorded in an append-only log with the
// operator's account (migration 20261221880000_infrastructure_permission.sql).
// Accounts are named only by internal ids, never by a name, an e-mail or an OIB.

/** The one permission of this contract, as it is named on the wire. */
export const INFRASTRUCTURE_PERMISSION = "infrastructure";

/** The most grants and log entries one answer of the operator's list carries. */
export const INFRASTRUCTURE_PERMISSIONS_PAGE = 1000;

/** What a log entry records. */
export const INFRASTRUCTURE_PERMISSION_ACTIONS = ["granted", "revoked"] as const;

const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));

/** Date.toISOString of a finite instant. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});

export const InfrastructureGrant = closed({
  permissionId: Uuid,
  /** The internal id of the account holding the grant; never a name. */
  userId: Uuid,
  /** The account's own institution. */
  institutionId: Uuid,
  grantedAt: Instant,
  /**
   * false when the account no longer has a network engineer appointment in
   * force nor a confirmed administrator role: the grant then opens nothing
   * until the role returns or the operator revokes it.
   */
  inForce: Type.Boolean(),
});

export const InfrastructurePermissionEvent = closed({
  eventId: Uuid,
  action: literals(INFRASTRUCTURE_PERMISSION_ACTIONS),
  permissionId: Uuid,
  userId: Uuid,
  institutionId: Uuid,
  /** The internal id of the operator's account that acted. */
  operatorId: Uuid,
  at: Instant,
});

const UserBody = closed({ userId: Uuid });

const OPERATOR_DOOR =
  "The pipeline decides who reaches it, before the route: 403 forbidden from a network outside the list (step 3), or for an account not on the operator list of the server or without a confirmed second factor (step 8); 401 unauthenticated without a live session. The database refuses any account without an operator row in force (403).";

const BODY_RULES =
  'The body is exactly {"userId": "<internal account id>"}, at most 128 bytes, sent as application/json; anything else is 422.';

export const opsInfrastructurePermissionsGet = defineRoute({
  id: "ops.infrastructure-permissions.get",
  method: "GET",
  path: "/api/v1/ops/infrastructure-permissions",
  inventory: "app/api/ops/infrastructure-permissions/route.ts",
  access: "operator",
  summary: `The operator's list of the permission infrastructure: the grants in force of every institution, oldest first (each with whether the account still holds a role that lets the grant act), and the log of grants and revocations, newest first, each with the operator's account; at most 1000 of each (truncated says more exist). Accounts are named only by internal ids. ${OPERATOR_DOOR}`,
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the grants in force and the log, possibly empty",
      body: closed({
        permission: Type.Literal(INFRASTRUCTURE_PERMISSION),
        grants: Type.Array(InfrastructureGrant, { maxItems: INFRASTRUCTURE_PERMISSIONS_PAGE }),
        events: Type.Array(InfrastructurePermissionEvent, {
          maxItems: INFRASTRUCTURE_PERMISSIONS_PAGE,
        }),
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

export const opsInfrastructurePermissionsPost = defineRoute({
  id: "ops.infrastructure-permissions.post",
  method: "POST",
  path: "/api/v1/ops/infrastructure-permissions",
  inventory: "app/api/ops/infrastructure-permissions/route.ts",
  access: "operator",
  summary: `The operator grants the permission infrastructure to an account. ${BODY_RULES} The account must hold a network engineer appointment in force or be a confirmed administrator of its institution, and may not be the operator's own (409); an unknown account is 404. A grant already in force stays as it is (changed false) and is not logged again; a new grant is logged with the operator's account and recorded as the log event operator.infrastructure_permission_changed. ${OPERATOR_DOOR}`,
  request: {
    contentType: "application/json",
    maxBodyBytes: 128,
    body: UserBody,
  },
  responses: [
    {
      status: 200,
      description: "the grant in force, new or already there",
      body: closed({
        permission: Type.Literal(INFRASTRUCTURE_PERMISSION),
        permissionId: Uuid,
        userId: Uuid,
        institutionId: Uuid,
        grantedAt: Instant,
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
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const opsInfrastructureRevocationsPost = defineRoute({
  id: "ops.infrastructure-revocations.post",
  method: "POST",
  path: "/api/v1/ops/infrastructure-permissions/revocations",
  inventory: "app/api/ops/infrastructure-permissions/revocations/route.ts",
  access: "operator",
  summary: `The operator revokes the account's grant of the permission infrastructure. ${BODY_RULES} An unknown account is 404. With a grant in force it is revoked, logged with the operator's account and recorded as the log event operator.infrastructure_permission_changed (changed true, revokedAt its time); without one nothing changes (changed false, permissionId and revokedAt null). ${OPERATOR_DOOR}`,
  request: {
    contentType: "application/json",
    maxBodyBytes: 128,
    body: UserBody,
  },
  responses: [
    {
      status: 200,
      description: "the revocation, or that there was no grant in force",
      body: closed({
        permission: Type.Literal(INFRASTRUCTURE_PERMISSION),
        permissionId: Type.Union([Uuid, Type.Null()]),
        userId: Uuid,
        institutionId: Uuid,
        revokedAt: Type.Union([Instant, Type.Null()]),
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

export const infrastructurePermissionGet = defineRoute({
  id: "infrastructure.permission.get",
  method: "GET",
  path: "/api/v1/infrastructure/permission",
  inventory: "app/api/infrastructure/permission/route.ts",
  access: "signed_in",
  summary:
    "The caller's own permission infrastructure: when it was granted. Only an account with a grant in force that still holds a network engineer appointment in force or a confirmed administrator role in its institution gets 200; any other account, a teacher, a student, an administrator or a network engineer without a grant, or one whose grant was revoked, is 403. The same check guards every route of the infrastructure view. Without a live session 401.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the caller holds the permission",
      body: closed({
        permission: Type.Literal(INFRASTRUCTURE_PERMISSION),
        grantedAt: Instant,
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

export const infrastructurePermissionRoutes = [
  opsInfrastructurePermissionsGet,
  opsInfrastructurePermissionsPost,
  opsInfrastructureRevocationsPost,
  infrastructurePermissionGet,
] as const;
