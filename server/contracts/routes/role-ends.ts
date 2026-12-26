// NAS-ROK-1-SRV: what a confirmed administrator reads about the end of a role: the end date of one
// role, the roles that end soon, and the people without a teacher role who still hold open work,
// so that the work is handed over (institution.mentorship-transfer). Who may is the SECURITY DEFINER
// reads' (app.role_expiry, app.role_expiries, app.work_without_role); the caller and the institution
// come only from the session. No e-mail address, OIB or AAI identifier, no work and no student.
import { Type, type Static, type TObject } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { EXPIRY_ROLES, ExpiryInstant, GrantReason } from "./role-expiry.ts";
import { END, Name } from "./teacher.ts";

/** Rows on one page of either list; the last page is shorter. */
export const ROLE_ENDS_PAGE = 100;
/** How many days ahead institution.role-expiries.get looks when the query does not say. */
export const ROLE_EXPIRIES_DAYS = 30;

const LowerUuid = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`,
});
const Person = {
  personId: LowerUuid,
  /** Both names or none: an account without a released name has none. */
  name: Type.Union([closed({ givenName: Name, familyName: Name }), Type.Null()]),
};
const Page = Type.Optional(Type.String({ pattern: `^[1-9]\\d{0,4}${END}` }));
const Count = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const PAGED = {
  page: Type.Integer({ minimum: 1, maximum: 99_999 }),
  total: Count,
};
const PAGE_RULE = `${ROLE_ENDS_PAGE} a page; page is the 1-based number of the page (1 by default) and total the number of all, so a page beyond the last is 200 and empty.`;
const REFUSALS =
  "The read is recorded as log_read on the institution. A caller who is not a confirmed administrator is 403; any other query is 422.";
const READ_ERRORS = [
  error(401, "unauthorized"),
  error(403, "forbidden"),
  error(422, "invalid_input"),
  error(503, "unavailable"),
] as const;
const ok = <T extends TObject>(description: string, body: T) =>
  ({ status: 200, description, body, headers: ["cache-control"] }) as const;

export const EndingRole = closed({
  ...Person,
  role: Type.Union([Type.Literal(EXPIRY_ROLES[0]), Type.Literal(EXPIRY_ROLES[1])]),
  expiresAt: ExpiryInstant,
});
export const WorkHolder = closed({
  ...Person,
  mentorships: Count,
  committees: Count,
  courses: Count,
});
export type EndingRoleBody = Static<typeof EndingRole>;
export type WorkHolderBody = Static<typeof WorkHolder>;

export const roleExpiryGet = defineRoute({
  id: "institution.role-expiry.get",
  method: "GET",
  path: "/api/v1/institution/admin/people/{userId}/roles/{role}/expiry",
  inventory: "app/api/institution/admin/people/[userId]/roles/[role]/expiry/route.ts",
  access: "institution_admin",
  summary:
    "The end date and the reason of the role in the path (teacher or admin) of the person in the path, for a confirmed administrator of the institution: what institution.role-expiry.post last set, each null when there is none. An administrator reads their own role too. The role must be in force: a pending, revoked or ended role, a person of another institution and a missing one are the same 404. The read is recorded as log_read on the institution. A caller who is not a confirmed administrator is 403; a malformed id and any other role are 422.",
  request: {
    params: closed({
      userId: Type.String({ minLength: 1 }),
      role: Type.String({ minLength: 1 }),
    }),
  },
  responses: [
    ok(
      "the end date and the reason",
      closed({
        expiresAt: Type.Union([ExpiryInstant, Type.Null()]),
        reason: Type.Union([GrantReason, Type.Null()]),
      }),
    ),
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const roleExpiriesGet = defineRoute({
  id: "institution.role-expiries.get",
  method: "GET",
  path: "/api/v1/institution/admin/role-expiries",
  inventory: "app/api/institution/admin/role-expiries/route.ts",
  access: "institution_admin",
  summary: `The teacher and administrator roles in force at the institution that end within days (1 to 366, ${ROLE_EXPIRIES_DAYS} by default), the soonest first, for a confirmed administrator of it: whose role, which one and when it ends. A role without an end date and one that has already ended are not in the list. ${PAGE_RULE} ${REFUSALS}`,
  request: {
    query: closed({
      page: Page,
      days: Type.Optional(
        Type.String({ pattern: `^(?:[1-9]\\d?|[12]\\d{2}|3[0-5]\\d|36[0-6])${END}` }),
      ),
    }),
  },
  responses: [
    ok(
      "a page of the roles, possibly none",
      closed({ roles: Type.Array(EndingRole, { maxItems: ROLE_ENDS_PAGE }), ...PAGED }),
    ),
  ],
  errors: READ_ERRORS,
});

export const workWithoutRoleGet = defineRoute({
  id: "institution.work-without-role.get",
  method: "GET",
  path: "/api/v1/institution/admin/work-without-role",
  inventory: "app/api/institution/admin/work-without-role/route.ts",
  access: "institution_admin",
  summary: `People of the institution who hold no teacher role in force but still hold open work, for a confirmed administrator of it: how many open mentorships, how many places in the committee of a work whose mentorship is open, and how many courses they teach or hold. What counts is what the preview of a transfer lists for the person. The role may have been revoked, may have ended or may never have been confirmed. In the order of the family and given name (hr collation), those without a name last. ${PAGE_RULE} ${REFUSALS}`,
  request: { query: closed({ page: Page }) },
  responses: [
    ok(
      "a page of the people, possibly none",
      closed({ people: Type.Array(WorkHolder, { maxItems: ROLE_ENDS_PAGE }), ...PAGED }),
    ),
  ],
  errors: READ_ERRORS,
});

export const roleEndsRoutes = [roleExpiryGet, roleExpiriesGet, workWithoutRoleGet] as const;
