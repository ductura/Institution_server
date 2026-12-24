// ADM-KOR-1-SRV (PRODUCT §3): the reader of institution.users.get, one page of
// the users of the administrator's own institution. One call of
// app.institution_users (migration 20261227344000), which decides who may read
// (ZD401, ZD403), returns only the session's institution, and filters, orders
// and cuts the page. Every row is checked here; a row outside the closed lists
// or with a broken shape makes the whole read "unavailable", never a shorter
// page. In the same transaction the session's account and institution are
// read, for the record of the read (log_read).
//
// D1 (Ductus#2077): search() is the reader of institution.users-search.get, one
// call of app.search_institution_users (migration 20261227461000) under the
// same rules. The 101st row is never a person of the answer, only "more".
import type { WithActor } from "../index.ts";

export const INSTITUTION_USER_ROLE_ORDER = [
  "admin",
  "network_engineer",
  "teacher",
  "student",
] as const;
export const INSTITUTION_USER_STATE_LIST = ["active", "pending", "left"] as const;
/** Rows of one page, the LIMIT of app.institution_users. */
export const INSTITUTION_USERS_PAGE_ROWS = 100;

type Role = (typeof INSTITUTION_USER_ROLE_ORDER)[number];
type State = (typeof INSTITUTION_USER_STATE_LIST)[number];

export type InstitutionUsersQuery = {
  readonly page: number;
  readonly role: Role | null;
  readonly state: State | null;
};

export type InstitutionUserRow = {
  readonly personId: string;
  readonly name: { readonly givenName: string; readonly familyName: string } | null;
  readonly roles: readonly Role[];
  readonly state: State;
};

export type InstitutionUsersResult =
  | {
      status: "ok";
      users: InstitutionUserRow[];
      /** All the users that match, not only those of the page. */
      total: number;
      /** The reader of the page, for the record of the read. */
      viewer: { readonly userId: string; readonly institutionId: string };
    }
  | Refusal;

export type InstitutionUsersSearchQuery = {
  readonly name: string;
  readonly role: Role | null;
  readonly state: State | null;
  /** Without those whom an appointment refuses in any case. */
  readonly appointable: boolean;
};

export type InstitutionUserFoundRow = {
  readonly personId: string;
  readonly name: { readonly givenName: string; readonly familyName: string };
  readonly roles: readonly Role[];
  readonly state: State;
  readonly sameName: boolean;
  readonly sameNameAndRoles: boolean;
};

type Refusal = { status: "unauthenticated" | "forbidden" | "invalid" | "unavailable" };

export type InstitutionUsersSearchResult =
  | {
      status: "ok";
      users: InstitutionUserFoundRow[];
      /** Whether others match beyond users. */
      more: boolean;
      viewer: { readonly userId: string; readonly institutionId: string };
    }
  | Refusal;

export type InstitutionUsersReader = {
  read(token: string, query: InstitutionUsersQuery): Promise<InstitutionUsersResult>;
  search(token: string, query: InstitutionUsersSearchQuery): Promise<InstitutionUsersSearchResult>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export const INSTITUTION_USERS_SQL = `SELECT total,
       user_id AS "userId",
       given_name AS "givenName",
       family_name AS "familyName",
       roles,
       state
  FROM app.institution_users($1, $2, $3)`;
export const INSTITUTION_USERS_SEARCH_SQL = `SELECT user_id AS "userId",
       given_name AS "givenName",
       family_name AS "familyName",
       roles,
       state,
       same_name AS "sameName",
       same_name_and_roles AS "sameNameAndRoles"
  FROM app.search_institution_users($1, $2, $3, $4)`;
const VIEWER_SQL = `SELECT user_id AS "userId", institution_id AS "institutionId" FROM app.current_actor()`;

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const uuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

/** The roles when each is known, none repeats and they stand in the closed order. */
function rolesOf(value: unknown): Role[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const roles = INSTITUTION_USER_ROLE_ORDER.filter((role) => value.includes(role));
  return roles.length === value.length && roles.every((role, at) => role === value[at])
    ? roles
    : undefined;
}

/** One checked row, or undefined for a row the read cannot vouch for. */
export function institutionUserRowOf(row: Record<string, unknown>): InstitutionUserRow | undefined {
  if (!uuid(row.userId)) return undefined;
  const { givenName, familyName } = row;
  let name: InstitutionUserRow["name"] = null;
  if (text(givenName) && text(familyName)) name = { givenName, familyName };
  else if (givenName !== null || familyName !== null) return undefined;
  const roles = rolesOf(row.roles);
  const state = INSTITUTION_USER_STATE_LIST.find((candidate) => candidate === row.state);
  if (roles === undefined || state === undefined) return undefined;
  // A person who holds a role is active, and nobody else is.
  if (roles.length > 0 !== (state === "active")) return undefined;
  return { personId: row.userId, name, roles, state };
}

/**
 * The page and its total. A page without people is one row that carries only
 * the total, so the total is exact on it too.
 */
export function institutionUsersPageOf(
  rows: readonly Record<string, unknown>[],
): { users: InstitutionUserRow[]; total: number } | undefined {
  const total = rows[0]?.total;
  if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0) return undefined;
  if (rows.length === 1 && rows[0]!.userId === null) return { users: [], total };
  if (rows.length > INSTITUTION_USERS_PAGE_ROWS || rows.length > total) return undefined;
  const users: InstitutionUserRow[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const user = institutionUserRowOf(row);
    if (user === undefined || row.total !== total || seen.has(user.personId)) return undefined;
    seen.add(user.personId);
    users.push(user);
  }
  return { users, total };
}

/** The people found, or undefined when any row, the one that only says "more" too, is broken. */
export function institutionUsersFoundOf(
  rows: readonly Record<string, unknown>[],
): { users: InstitutionUserFoundRow[]; more: boolean } | undefined {
  if (rows.length > INSTITUTION_USERS_PAGE_ROWS + 1) return undefined;
  const users: InstitutionUserFoundRow[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const user = institutionUserRowOf(row);
    const { sameName, sameNameAndRoles } = row;
    if (user === undefined || user.name === null || seen.has(user.personId)) return undefined;
    if (typeof sameName !== "boolean" || typeof sameNameAndRoles !== "boolean") return undefined;
    if (sameNameAndRoles && !sameName) return undefined;
    seen.add(user.personId);
    users.push({ ...user, name: user.name, sameName, sameNameAndRoles });
  }
  return {
    users: users.slice(0, INSTITUTION_USERS_PAGE_ROWS),
    more: users.length > INSTITUTION_USERS_PAGE_ROWS,
  };
}

function refusalOf(error: unknown): Refusal {
  let code: unknown;
  try {
    code = error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    code = undefined;
  }
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "forbidden" };
  if (code === "ZD422") return { status: "invalid" };
  return { status: "unavailable" };
}

export function createInstitutionUsersReader(withActor: WithActor): InstitutionUsersReader {
  /** The rows of one read and who read them, in one transaction; or why there are none. */
  async function rowsFor(token: string, sql: string, values: readonly unknown[]) {
    let rows: readonly Record<string, unknown>[];
    let viewer: Record<string, unknown> | undefined;
    try {
      ({ rows, viewer } = await withActor(token, async (tx) => {
        const list = await tx.query<Record<string, unknown>>(sql, [...values]);
        const actor = await tx.query<Record<string, unknown>>(VIEWER_SQL, []);
        return { rows: list.rows, viewer: actor.rows[0] };
      }));
    } catch (error) {
      return refusalOf(error);
    }
    if (viewer === undefined || !uuid(viewer.userId) || !uuid(viewer.institutionId)) {
      return { status: "unavailable" } as const;
    }
    return {
      status: "ok",
      rows,
      viewer: { userId: viewer.userId, institutionId: viewer.institutionId },
    } as const;
  }

  return {
    async read(token, query) {
      const result = await rowsFor(token, INSTITUTION_USERS_SQL, [
        query.page,
        query.role,
        query.state,
      ]);
      if (result.status !== "ok") return result;
      const page = institutionUsersPageOf(result.rows);
      if (page === undefined) return { status: "unavailable" };
      return { status: "ok", ...page, viewer: result.viewer };
    },
    async search(token, query) {
      const result = await rowsFor(token, INSTITUTION_USERS_SEARCH_SQL, [
        query.name,
        query.role,
        query.state,
        query.appointable,
      ]);
      if (result.status !== "ok") return result;
      const found = institutionUsersFoundOf(result.rows);
      if (found === undefined) return { status: "unavailable" };
      return { status: "ok", ...found, viewer: result.viewer };
    },
  };
}
