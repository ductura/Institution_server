import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { END, Name } from "./teacher.ts";

// ADM-KOR-1-SRV (Ductus#2074, orchestrator 19. 12. 2026.): the list of all users of the
// institution for its confirmed administrator: who each person is, in which roles, when they last
// signed in and in what state. Served by server/http/institution-users over the SECURITY DEFINER
// read app.institution_users. This read of the accounts is a right of its own, granted by the owner
// on 22. 12. 2026. (Ductus#2077, c.7947097906).
//
// Fixed by the contract:
// * The institution and the caller come only from the session (rule U1); a person of another
//   institution is never in the list.
// * An application administrator is in the list only while they also hold a role of the
//   institution or are enrolled in a course, and only with those roles: the application role is
//   never shown. No e-mail address, no OIB and no AAI identifier (D-09, D-16).
// * The list is of accounts: an imported teacher who has not signed in yet has none and is not in it.
// * The state is read from the accounts and roles alone: no activity tracking is added for it.
// * lastSignInAt: DAN-581 (c.6674436818) decided that no login time is shown until a new
//   decision. The field is therefore always present and null until that decision; the contract
//   leaves room for it because a field added later to a closed body is a breaking change
//   (contracts:breaking). A client shows "unknown" for null, never "never".

/** The roles a person can hold in the list, in the order of institution.access-list.get plus student. */
export const INSTITUTION_USER_ROLES = ["admin", "network_engineer", "teacher", "student"] as const;

/**
 * active: the account can sign in and holds a role in force or is enrolled in a course.
 * pending: the account holds nothing in force yet: a role waits for confirmation, or it never had
 * a role or a course. left: the person was offboarded (institution.person-offboarding.post) or every
 * role of theirs ended, and they are in no course.
 */
export const INSTITUTION_USER_STATES = ["active", "pending", "left"] as const;

/** Users on one page; the last page is shorter. */
export const INSTITUTION_USERS_PAGE = 100;

const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));

const LowerUuid = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`,
});
/** Date.toISOString of a finite instant. */
const Instant = Type.String({
  pattern: `^\\d{4}-\\d{2}-\\d{2}T(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d\\.\\d{3}Z${END}`,
});
/** Both names or none: an account without a released name has none. */
const PersonName = Type.Union([closed({ givenName: Name, familyName: Name }), Type.Null()]);

export const InstitutionUser = closed({
  personId: LowerUuid,
  name: PersonName,
  /** Roles held now, in the order of INSTITUTION_USER_ROLES, none repeated; empty for a person without one. */
  roles: Type.Array(literals(INSTITUTION_USER_ROLES), {
    maxItems: INSTITUTION_USER_ROLES.length,
    uniqueItems: true,
  }),
  state: literals(INSTITUTION_USER_STATES),
  /** Null until the owner decides to show it (DAN-581); see the header of this file. */
  lastSignInAt: Type.Union([Instant, Type.Null()]),
});

export const institutionUsersGet = defineRoute({
  id: "institution.users.get",
  method: "GET",
  path: "/api/v1/institution/users",
  inventory: "app/api/institution/users/route.ts",
  access: "institution_admin",
  summary: `One page of the users of the caller's institution, for a confirmed administrator of it: each with personId, name (null when the account has none released), the roles held now (administrator, network engineer, teacher, student), the state (active, pending or left) and lastSignInAt (null: the time of a login is not shown until the owner decides it, DAN-581). ${INSTITUTION_USERS_PAGE} users a page, by family and given name (hr collation), then id, those without a name last; page is the 1-based number of the page (1 by default), total the number of users of the institution that match, so a page beyond the last is 200 with no users. role and state filter the list, each at most once. No e-mail address, OIB or AAI identifier, and not the application administrator. Any other query is 422. Anyone who is not a confirmed administrator of the institution is 403; a person of another institution is never listed.`,
  request: {
    query: closed({
      page: Type.Optional(Type.String({ pattern: "^[1-9]\\d{0,4}$" })),
      role: Type.Optional(literals(INSTITUTION_USER_ROLES)),
      state: Type.Optional(literals(INSTITUTION_USER_STATES)),
    }),
  },
  responses: [
    {
      status: 200,
      description: "a page of users, possibly none",
      body: closed({
        users: Type.Array(InstitutionUser, { maxItems: INSTITUTION_USERS_PAGE }),
        page: Type.Integer({ minimum: 1, maximum: 99_999 }),
        total: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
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

export const institutionUsersRoutes = [institutionUsersGet] as const;
