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

/** The longest name searched for, in characters. */
export const INSTITUTION_USERS_SEARCH_NAME_MAX = 100;

/** Users on one page, and people in one answer of the search; the last page is shorter. */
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
const FullName = closed({ givenName: Name, familyName: Name });
/** Both names or none: an account without a released name has none. */
const PersonName = Type.Union([FullName, Type.Null()]);
/** Roles held now, in the order of INSTITUTION_USER_ROLES, none repeated; empty for a person without one. */
const Roles = Type.Array(literals(INSTITUTION_USER_ROLES), {
  maxItems: INSTITUTION_USER_ROLES.length,
  uniqueItems: true,
});

export const InstitutionUser = closed({
  personId: LowerUuid,
  name: PersonName,
  roles: Roles,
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

/**
 * One person found by name (Ductus#2077, D1). A person without a released name is never found, so
 * the name is always there. The two marks compare the person with everyone the same search finds,
 * also with those beyond the answer: two people a list would show alike must be told apart
 * before one of them is chosen.
 */
export const InstitutionUserFound = closed({
  personId: LowerUuid,
  name: FullName,
  roles: Roles,
  state: literals(INSTITUTION_USER_STATES),
  /** Another person found has the same given and family name, case and diacritics aside. */
  sameName: Type.Boolean(),
  /** Another person found has the same name and the same roles; only together with sameName. */
  sameNameAndRoles: Type.Boolean(),
});

export const institutionUsersSearchGet = defineRoute({
  id: "institution.users-search.get",
  method: "GET",
  path: "/api/v1/institution/users/search",
  inventory: "app/api/institution/users/search/route.ts",
  access: "institution_admin",
  summary: `People of the caller's institution found by a part of their name, for a confirmed administrator of it, in one answer: each with personId, name, the roles held now, the state (as in institution.users.get) and two marks, sameName (another person found has the same name) and sameNameAndRoles (and the same roles too). Each word of name, in any order, is looked for as literal text anywhere in the given and family name; case and diacritics do not count. name has at most ${INSTITUTION_USERS_SEARCH_NAME_MAX} characters, at least 2 besides spaces and marks, and no control character. role and state filter as in institution.users.get; appointable=true leaves out the caller and everyone who left the institution, whom the appointment of an administrator or a network engineer refuses. At most ${INSTITUTION_USERS_PAGE} people, by family and given name (hr collation), then id; more says that others match too and the search should be narrowed. A person without a released name is never found. No e-mail address, OIB or AAI identifier. Each parameter at most once; any other query is 422. Anyone who is not a confirmed administrator of the institution is 403; a person of another institution is never found.`,
  request: {
    query: closed({
      name: Type.String({ minLength: 2, maxLength: INSTITUTION_USERS_SEARCH_NAME_MAX }),
      role: Type.Optional(literals(INSTITUTION_USER_ROLES)),
      state: Type.Optional(literals(INSTITUTION_USER_STATES)),
      appointable: Type.Optional(Type.Literal("true")),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the people found, possibly none",
      body: closed({
        users: Type.Array(InstitutionUserFound, { maxItems: INSTITUTION_USERS_PAGE }),
        more: Type.Boolean(),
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

export const institutionUsersRoutes = [institutionUsersGet, institutionUsersSearchGet] as const;
