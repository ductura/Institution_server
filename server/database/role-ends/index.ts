// NAS-ROK-1-SRV: the end of a role and the open work of people without one, only through
// app.role_expiry, app.role_expiries and app.work_without_role (migration
// 20261228170000_role_ends_and_open_work.sql). The reads decide who may (a confirmed administrator in
// force of the session's institution) and raise ZD401, ZD403 or ZD422; this file only checks the
// shape of their rows, and a row it cannot vouch for makes the whole read fail, never a shorter
// page. Each read also returns whose session it was, for the record of the read (log_read).
import type { WithActor } from "../index.ts";

/** Rows of one page, the LIMIT of both lists. */
export const ROLE_ENDS_PAGE_ROWS = 100;

const EXPIRY_SQL = `SELECT expires_at AS "expiresAt", reason FROM app.role_expiry($1, $2)`;
const PERSON = `total, user_id AS "userId", given_name AS "givenName", family_name AS "familyName"`;
const EXPIRIES_SQL = `SELECT ${PERSON}, role, expires_at AS "expiresAt" FROM app.role_expiries($1, $2)`;
const WORK_SQL = `SELECT ${PERSON}, mentorships, committees, courses FROM app.work_without_role($1)`;
const VIEWER_SQL = `SELECT user_id AS "userId", institution_id AS "institutionId" FROM app.current_actor()`;

type Row = Record<string, unknown>;
type Person = {
  readonly personId: string;
  readonly name: { readonly givenName: string; readonly familyName: string } | null;
};
export type EndingRole = Person & {
  readonly role: "teacher" | "admin";
  readonly expiresAt: string;
};
export type WorkHolder = Person & {
  readonly mentorships: number;
  readonly committees: number;
  readonly courses: number;
};

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const count = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

function instantOf(value: unknown): string {
  const at = value instanceof Date || text(value) ? new Date(value) : undefined;
  if (at === undefined || Number.isNaN(at.getTime())) throw new Error("invalid end of a role");
  return at.toISOString();
}

function personOf(row: Row): Person {
  const { userId, givenName, familyName } = row;
  if (!text(userId) || text(givenName) !== text(familyName)) throw new Error("invalid person row");
  const name = text(givenName) && text(familyName) ? { givenName, familyName } : null;
  return { personId: userId, name };
}

export function endingRoleOf(row: Row): EndingRole {
  if (row.role !== "teacher" && row.role !== "admin") throw new Error("invalid role row");
  return { ...personOf(row), role: row.role, expiresAt: instantOf(row.expiresAt) };
}

export function workHolderOf(row: Row): WorkHolder {
  const { mentorships, committees, courses } = row;
  if (!count(mentorships) || !count(committees) || !count(courses)) {
    throw new Error("invalid work row");
  }
  // Nobody is listed for holding nothing.
  if (mentorships + committees + courses === 0) throw new Error("invalid work row");
  return { ...personOf(row), mentorships, committees, courses };
}

/** The rows of a page and the total; a page without rows is one row with the total alone. */
export function roleEndsPageOf<T>(
  rows: readonly Row[],
  itemOf: (row: Row) => T,
): { items: T[]; total: number } {
  const total = rows[0]?.total;
  if (!count(total)) throw new Error("invalid total");
  if (rows.length === 1 && rows[0]!.userId === null) return { items: [], total };
  if (rows.length > ROLE_ENDS_PAGE_ROWS || rows.length > total) throw new Error("invalid page");
  return { items: rows.map(itemOf), total };
}

export function createRoleEndsStore(withActor: WithActor) {
  /** The rows of one read and who read them, in one transaction. */
  const read = <T>(
    token: string,
    sql: string,
    values: readonly unknown[],
    of: (rows: readonly Row[]) => T,
  ) =>
    withActor(token, async (tx) => {
      const { rows } = await tx.query<Row>(sql, [...values]);
      const viewer = (await tx.query<Row>(VIEWER_SQL, [])).rows[0];
      if (!text(viewer?.userId) || !text(viewer.institutionId)) throw new Error("invalid viewer");
      return {
        result: of(rows),
        viewer: { userId: viewer.userId, institutionId: viewer.institutionId },
      };
    });
  return {
    /** The end of one role in force; result is null when the person holds no such role here. */
    expiry: (token: string, userId: string, role: "teacher" | "admin") =>
      read(token, EXPIRY_SQL, [userId, role], (rows) => {
        const row = rows[0];
        if (row === undefined) return null;
        const { expiresAt, reason } = row;
        if (rows.length !== 1 || (reason !== null && !text(reason))) {
          throw new Error("invalid end of a role");
        }
        return { expiresAt: expiresAt === null ? null : instantOf(expiresAt), reason };
      }),
    expiries: (token: string, page: number, days: number) =>
      read(token, EXPIRIES_SQL, [page, days], (rows) => roleEndsPageOf(rows, endingRoleOf)),
    workWithoutRole: (token: string, page: number) =>
      read(token, WORK_SQL, [page], (rows) => roleEndsPageOf(rows, workHolderOf)),
  };
}

export type RoleEndsStore = ReturnType<typeof createRoleEndsStore>;
