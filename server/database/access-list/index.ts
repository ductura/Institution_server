// PRISTUP-POPIS-SRV (PRODUCT §3, §6): the reader of institution.access-list.get
// and of its CSV extract, the monthly review of who holds which access role in
// the administrator's own institution. One call of
// app.institution_access_list (migration 20261224300000), which decides who
// may read (ZD401, ZD403) and returns only the session's institution. Every
// row is checked here; a row outside the closed lists or with a broken shape
// makes the whole read "unavailable", never a shorter list. In the same
// transaction the session's account and institution are read, for the record
// of the read (log_read). Nothing is cut: the list is all the people who hold a
// role now.
import type { WithActor } from "../index.ts";

export const ACCESS_LIST_ROLE_ORDER = ["admin", "network_engineer", "teacher"] as const;

export type AccessListName = { readonly givenName: string; readonly familyName: string };

export type AccessListPerson = {
  readonly personId: string;
  readonly name: AccessListName | null;
};

export type AccessListRow = {
  readonly personId: string;
  readonly name: AccessListName | null;
  readonly role: (typeof ACCESS_LIST_ROLE_ORDER)[number];
  /** Date.toISOString of the moment the role was confirmed or appointed. */
  readonly grantedAt: string;
  /** Who confirmed or appointed it; null for the first administrator. */
  readonly grantedBy: AccessListPerson | null;
};

export type AccessListResult =
  | {
      status: "ok";
      entries: AccessListRow[];
      /** The reader of the list, for the record of the read. */
      viewer: { readonly userId: string; readonly institutionId: string };
    }
  | { status: "unauthenticated" | "forbidden" | "unavailable" };

export type AccessListReader = {
  read(token: string): Promise<AccessListResult>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export const ACCESS_LIST_SQL = `SELECT person_id AS "personId",
       given_name AS "givenName",
       family_name AS "familyName",
       role,
       granted_at AS "grantedAt",
       granted_by AS "grantedBy",
       granted_by_given_name AS "grantedByGivenName",
       granted_by_family_name AS "grantedByFamilyName"
  FROM app.institution_access_list()`;
const VIEWER_SQL = `SELECT user_id AS "userId", institution_id AS "institutionId" FROM app.current_actor()`;

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const uuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

/** Both parts or none; half a name is a broken row. */
function nameOf(given: unknown, family: unknown): AccessListName | null | undefined {
  if (given === null && family === null) return null;
  if (text(given) && text(family)) return { givenName: given, familyName: family };
  return undefined;
}

/** One checked row, or undefined for a row the read cannot vouch for. */
export function accessListRowOf(row: Record<string, unknown>): AccessListRow | undefined {
  if (!uuid(row.personId)) return undefined;
  const role = ACCESS_LIST_ROLE_ORDER.find((candidate) => candidate === row.role);
  if (role === undefined) return undefined;
  const granted = row.grantedAt;
  if (!(granted instanceof Date) || Number.isNaN(granted.getTime())) return undefined;
  const name = nameOf(row.givenName, row.familyName);
  if (name === undefined) return undefined;
  let grantedBy: AccessListPerson | null = null;
  if (row.grantedBy !== null) {
    if (!uuid(row.grantedBy)) return undefined;
    const byName = nameOf(row.grantedByGivenName, row.grantedByFamilyName);
    if (byName === undefined) return undefined;
    grantedBy = { personId: row.grantedBy, name: byName };
  } else if (row.grantedByGivenName !== null || row.grantedByFamilyName !== null) {
    return undefined;
  }
  return { personId: row.personId, name, role, grantedAt: granted.toISOString(), grantedBy };
}

const collator = new Intl.Collator("hr");

/** Administrators, network engineers, teachers; then family and given name, those without a name last, then id. */
export function compareAccessListRows(a: AccessListRow, b: AccessListRow): number {
  const byRole = ACCESS_LIST_ROLE_ORDER.indexOf(a.role) - ACCESS_LIST_ROLE_ORDER.indexOf(b.role);
  if (byRole !== 0) return byRole;
  if ((a.name === null) !== (b.name === null)) return a.name === null ? 1 : -1;
  if (a.name !== null && b.name !== null) {
    const byFamily = collator.compare(a.name.familyName, b.name.familyName);
    if (byFamily !== 0) return byFamily;
    const byGiven = collator.compare(a.name.givenName, b.name.givenName);
    if (byGiven !== 0) return byGiven;
  }
  return a.personId < b.personId ? -1 : a.personId > b.personId ? 1 : 0;
}

function refusalOf(error: unknown): AccessListResult {
  let code: unknown;
  try {
    code = error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    code = undefined;
  }
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "forbidden" };
  return { status: "unavailable" };
}

export function createAccessListReader(withActor: WithActor): AccessListReader {
  return {
    async read(token) {
      let rows: readonly Record<string, unknown>[];
      let viewer: Record<string, unknown> | undefined;
      try {
        ({ rows, viewer } = await withActor(token, async (tx) => {
          const list = await tx.query<Record<string, unknown>>(ACCESS_LIST_SQL, []);
          const actor = await tx.query<Record<string, unknown>>(VIEWER_SQL, []);
          return { rows: list.rows, viewer: actor.rows[0] };
        }));
      } catch (error) {
        return refusalOf(error);
      }
      if (viewer === undefined || !uuid(viewer.userId) || !uuid(viewer.institutionId)) {
        return { status: "unavailable" };
      }
      const entries: AccessListRow[] = [];
      for (const row of rows) {
        const entry = accessListRowOf(row);
        if (entry === undefined) return { status: "unavailable" };
        entries.push(entry);
      }
      entries.sort(compareAccessListRows);
      return {
        status: "ok",
        entries,
        viewer: { userId: viewer.userId, institutionId: viewer.institutionId },
      };
    },
  };
}
