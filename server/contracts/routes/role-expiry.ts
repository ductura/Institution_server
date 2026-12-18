// PRISTUP-ROK-SRV: a confirmed administrator in force of the caller's institution gives a teacher
// or administrator role of another person of the institution an end date and a reason, or takes
// the end date away. A role past its end date is out of force everywhere at once (the predicate
// institution.role_in_force, migration 20261224300000); a role that has ended comes back only by a
// new confirmation, never through this route. Who may is the SECURITY DEFINER RPC's
// (app.set_role_expiry, migration 20261224310000); the caller and the institution come only from
// the session.
import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";

/** The roles that may be given an end date, as the path names them. */
export const EXPIRY_ROLES = ["teacher", "admin"] as const;
/** An instant in UTC with milliseconds, as the server writes one. */
export const ExpiryInstant = Type.String({
  pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z${END}`,
});
/** 1 to 500 code points, no control character, no space at either end. */
export const GrantReason = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,500}(?<!\\s)${END}`,
});

export const roleExpiryRoutes = [
  defineRoute({
    id: "institution.role-expiry.post",
    method: "POST",
    path: "/api/v1/institution/admin/people/{userId}/roles/{role}/expiry",
    inventory: "app/api/institution/admin/people/[userId]/roles/[role]/expiry/route.ts",
    access: "institution_admin",
    summary:
      "A confirmed administrator of the institution gives the role in the path (teacher or admin) of the person in the path an end date and a reason, or takes them away with null. From the end date on the role is out of force everywhere; it comes back only by a new confirmation. changed is false when the role already stood so, and nothing is written; every change is recorded in the institution's log. The role must be in force: a pending, revoked or ended role, a person of another institution and a missing one are 404. A caller who is not an administrator, and an administrator naming their own role, is 403. An administrator role is given an end date only while another administrator in force has none: otherwise 409. An end date not in the future, a role other than teacher or admin and a malformed id or reason are 422.",
    request: {
      contentType: "application/json",
      maxBodyBytes: 4096,
      params: closed({
        userId: Type.String({ minLength: 1 }),
        role: Type.String({ minLength: 1 }),
      }),
      body: closed({
        expiresAt: Type.Union([ExpiryInstant, Type.Null()]),
        reason: Type.Union([GrantReason, Type.Null()]),
      }),
    },
    responses: [
      {
        status: 200,
        description: "whether the role changed",
        body: closed({ changed: Type.Boolean() }),
        headers: ["cache-control"],
      },
    ],
    errors: [
      ...MUTATION_GUARD,
      error(401, "unauthorized"),
      error(403, "forbidden"),
      error(404, "not_found"),
      error(409, "conflict"),
      error(422, "invalid_input"),
      error(503, "unavailable"),
      error(415, "unsupported_media_type"),
      error(400, "invalid_json"),
    ],
  }),
] as const;
