// ARH-D1 (plan ARHITEKTURA-ULOGA, ductura/.github#232; D-297): the institution administrator
// appoints the institution's administrators and network engineers. A list of who holds either
// office now, an administrator's appointment, and a network engineer's appointment and revocation.
// O3: a network engineer's scope is only their own institution, so every appointment is of an
// account of the caller's institution. Who may is the SECURITY DEFINER RPC's
// (institution.admin_appoint_admin, identity.appoint_network_engineer,
// identity.revoke_network_engineer): a confirmed administrator in office of the session's
// institution. The caller and the institution come only from the session, the person only from the
// path. An administrator's revocation by another administrator does not exist: it is the
// operator's (institution.revoke_institution_admin).
import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { AccessListEntry } from "./access-list.ts";
import { MUTATION_GUARD } from "./shared.ts";

const UserId = Type.String({
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
});

/** Exactly {}: the body carries nothing. */
const EMPTY_BODY = {
  contentType: "application/json",
  maxBodyBytes: 64,
  body: Type.Object({}, { maxProperties: 0 }),
} as const;

const MUTATION_ERRORS = [
  ...MUTATION_GUARD,
  error(401, "unauthorized"),
  error(403, "forbidden"),
  error(404, "not_found"),
  error(422, "invalid_input"),
  error(503, "unavailable"),
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
];

const SAME_404 =
  "A caller who is not a confirmed administrator is 403; for an administrator, themself, a person of another institution and a missing one are the same 404.";

export const institutionAppointmentsGet = defineRoute({
  id: "institution.appointments.get",
  method: "GET",
  path: "/api/v1/institution/admin/appointments",
  inventory: "app/api/institution/admin/appointments/route.ts",
  access: "institution_admin",
  summary:
    "The administrators and network engineers of the caller's institution now, for a confirmed administrator of it: the rows of institution.access-list.get with role admin or network_engineer, in its order. No query; any query is 422. The read is recorded as log_read on the institution. 401 without a live session, 403 for an account that is not a confirmed administrator and for a read that is not same-origin; another institution's people are never in the answer.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the people in office, at least the administrator who asks",
      body: closed({ entries: Type.Array(AccessListEntry) }),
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

export const adminAppointmentPost = defineRoute({
  id: "institution.admin-appointment.post",
  method: "POST",
  path: "/api/v1/institution/admin/people/{userId}/admin-appointment",
  inventory: "app/api/institution/admin/people/[userId]/admin-appointment/route.ts",
  access: "institution_admin",
  summary: `A confirmed administrator of the institution appoints the person in the path, an account of the same institution, as an administrator. The body is exactly {}. appointed is false when the person is already an administrator in office, and nothing is written; otherwise the appointment is recorded in the institution's log. ${SAME_404}`,
  request: { params: closed({ userId: UserId }), ...EMPTY_BODY },
  responses: [
    {
      status: 200,
      description: "appointed now, or already in office",
      body: closed({ appointed: Type.Boolean() }),
      headers: ["cache-control"],
    },
  ],
  errors: MUTATION_ERRORS,
});

export const networkEngineerAppointmentPost = defineRoute({
  id: "institution.network-engineer-appointment.post",
  method: "POST",
  path: "/api/v1/institution/admin/people/{userId}/network-engineer-appointment",
  inventory: "app/api/institution/admin/people/[userId]/network-engineer-appointment/route.ts",
  access: "institution_admin",
  summary: `A confirmed administrator of the institution appoints the person in the path, an account of the same institution, as its network engineer; the appointment reaches only that institution. The body is exactly {}. appointed is false when the person already holds an open appointment, and nothing is written; otherwise the appointment is recorded in the institution's log. ${SAME_404}`,
  request: { params: closed({ userId: UserId }), ...EMPTY_BODY },
  responses: [
    {
      status: 200,
      description: "appointed now, or already appointed",
      body: closed({ appointed: Type.Boolean() }),
      headers: ["cache-control"],
    },
  ],
  errors: MUTATION_ERRORS,
});

export const networkEngineerRevocationPost = defineRoute({
  id: "institution.network-engineer-revocation.post",
  method: "POST",
  path: "/api/v1/institution/admin/people/{userId}/network-engineer-revocation",
  inventory: "app/api/institution/admin/people/[userId]/network-engineer-revocation/route.ts",
  access: "institution_admin",
  summary:
    "A confirmed administrator of the institution ends the open network engineer appointment of the person in the path. The body is exactly {}. revoked is false for a person of the institution without an open appointment, and nothing is written; otherwise the revocation is recorded in the institution's log. A caller who is not a confirmed administrator is 403; a person of another institution and a missing one are 404.",
  request: { params: closed({ userId: UserId }), ...EMPTY_BODY },
  responses: [
    {
      status: 200,
      description: "revoked now, or there was no open appointment",
      body: closed({ revoked: Type.Boolean() }),
      headers: ["cache-control"],
    },
  ],
  errors: MUTATION_ERRORS,
});

export const institutionAppointmentRoutes = [
  institutionAppointmentsGet,
  adminAppointmentPost,
  networkEngineerAppointmentPost,
  networkEngineerRevocationPost,
] as const;
