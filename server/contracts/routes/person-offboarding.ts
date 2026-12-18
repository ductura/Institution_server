// PRISTUP-ODLAZAK-SRV: a person leaves the institution. A confirmed administrator in office of the
// caller's institution revokes, in one transaction, every open teacher and administrator role of
// the person (a pending one too) and their open network engineer appointment, and closes every
// live session of the person, so the old cookie is refused from then on. Course memberships and
// mentorships stay (a mentorship moves with mentorship.transfer.post). The registry clerk, the
// infrastructure permission and the application administrator are not touched here: they belong
// to the operator, the platform operator and the owner. Who may is the SECURITY DEFINER RPC's
// (app.offboard_person); the caller and the institution come only from the session.
import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";

/** Lowercase UUID, as the database returns it. */
const Uuid = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`,
});
const Count = Type.Integer({ minimum: 0, maximum: 2_147_483_647 });
/** 1 to 500 code points, no control character, no space at either end. */
export const OffboardingReason = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,500}(?<!\\s)${END}`,
});

export const personOffboardingRoutes = [
  defineRoute({
    id: "institution.person-offboarding.post",
    method: "POST",
    path: "/api/v1/institution/admin/people/{userId}/offboarding",
    inventory: "app/api/institution/admin/people/[userId]/offboarding/route.ts",
    access: "institution_admin",
    summary:
      "A confirmed administrator of the institution records that the person in the path leaves, with a reason: in one transaction every open teacher and administrator role of the person (pending ones too) and their network engineer appointment end, and every live session of the person closes, so their old cookie is refused. Course memberships and mentorships stay; move a mentorship with mentorship.transfer.post. The registry clerk, the infrastructure permission and the application administrator are not changed here. The offboarding is recorded in the institution's log. A person without an open role or appointment (a student, for one) is not signed out: like a retry, which finds nothing to end, it answers offboardingId null and writes nothing. A caller who is not an administrator, and an administrator naming themself, is 403; a person of another institution and a missing one are 404; a malformed id or reason is 422.",
    request: {
      contentType: "application/json",
      maxBodyBytes: 4096,
      params: closed({ userId: Type.String({ minLength: 1 }) }),
      body: closed({ reason: OffboardingReason }),
    },
    responses: [
      {
        status: 200,
        description: "the offboarding, or none when there was nothing to end",
        body: closed({
          offboardingId: Type.Union([Uuid, Type.Null()]),
          revokedRoles: Count,
          closedSessions: Count,
        }),
        headers: ["cache-control"],
      },
    ],
    errors: [
      ...MUTATION_GUARD,
      error(401, "unauthorized"),
      error(403, "forbidden"),
      error(404, "not_found"),
      error(422, "invalid_input"),
      error(503, "unavailable"),
      error(415, "unsupported_media_type"),
      error(400, "invalid_json"),
    ],
  }),
] as const;
