// The caller's own account for GET /api/v1/me (contract Ductus#2028
// c.6993786629 §3.3): one withActor transaction, one statement. Who the caller
// is comes from the session token inside app.my_account(), never from a
// parameter. ZD401 (no live session) is `unauthenticated`; any other error is
// thrown on, and the route answers it as 503. The internal ids of the person
// and the institution come from app.current_actor() in the same statement, so
// the route can make the journal scope (SRV-JS); they are kept apart from the
// account and never sent. ARH-B1b (owner's decision O5): roles may be empty;
// a person with no role no longer reads the default student.
//
// SRV-PRAVILA-FAKULTETA: the unit (sastavnica) of the person is the faculty of
// the Lekta package of the profile the institution has set (lekta.profile,
// read in the same statement through app.my_lekta_profile, as a student reads
// it); its name is the institution's. The institution is the one the AAI@EduHr
// home organisation chose at login, so the unit is never the person's input.
//
// FAK-5-SRV: when no profile is set, the unit is the faculty the directory names
// for the home organisation, for every role. app.my_home_org is null when one is
// set, so an account that may not read the profile, or a profile without a
// package, gives no unit instead of one the administrator's choice may
// contradict. Null too for a home organisation that several faculties share or
// the directory does not know: nothing here picks one.
import {
  facultyOfHomeOrg,
  facultyUnit,
  lektaPackageOf,
  lektaProfileOf,
  type LektaPackage,
} from "../domain/index.ts";

import type { WithActor } from "./with-actor.ts";

/** The roles app.my_account() may name, in its words. */
export const MY_ACCOUNT_ROLES = [
  "student",
  "teacher",
  "network_engineer",
  "institution_admin",
] as const;
export type MyAccountRole = (typeof MY_ACCOUNT_ROLES)[number];

export type MyUnit = { readonly slug: string; readonly displayName: string | null };

export type MyAccount = {
  readonly institution: { readonly slug: string; readonly displayName: string | null };
  readonly roles: readonly MyAccountRole[];
  readonly displayName: string | null;
  readonly unit: MyUnit | null;
};

/** The unit of the institution's stored Lekta profile, else of its home organisation, or null (see above). */
export function unitOf(
  storedProfile: unknown,
  homeOrg: string | null,
  institutionDisplayName: string | null,
  packageOf: (profileId: string | null) => LektaPackage | null = lektaPackageOf,
): MyUnit | null {
  const pkg = packageOf(lektaProfileOf(storedProfile));
  const faculty = facultyOfHomeOrg(storedProfile === null ? homeOrg : null);
  const slug = pkg?.fakultet ?? (faculty.kind === "one" ? faculty.unit.id : null);
  if (slug === null) return null;
  return { slug, displayName: institutionDisplayName ?? facultyUnit(slug)?.name ?? null };
}

export type MyAccountResult =
  | {
      readonly ok: true;
      readonly value: MyAccount;
      readonly userId: string;
      readonly institutionId: string;
    }
  | { readonly ok: false; readonly reason: "unauthenticated" };

export type MyAccountReader = (token: string) => Promise<MyAccountResult>;

const READ_SQL = `SELECT m.institution_slug, m.institution_display_name AS "institutionDisplayName",
       m.display_name AS "displayName", m.roles, app.my_lekta_profile() AS "lektaProfile",
       app.my_home_org() AS "homeOrg",
       a.user_id::text AS "userId", a.institution_id::text AS "institutionId"
  FROM app.my_account() m CROSS JOIN app.current_actor() a`;

type Row = {
  institution_slug: unknown;
  institutionDisplayName: unknown;
  displayName: unknown;
  roles: unknown;
  lektaProfile: unknown;
  homeOrg: unknown;
  userId: unknown;
  institutionId: unknown;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

const isRole = (value: unknown): value is MyAccountRole =>
  typeof value === "string" && (MY_ACCOUNT_ROLES as readonly string[]).includes(value);
const isTextOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === "string";

function resultOf(rows: readonly Row[]): MyAccountResult & { ok: true } {
  const row = rows.length === 1 ? rows[0] : undefined;
  if (
    row === undefined ||
    !isUuid(row.userId) ||
    !isUuid(row.institutionId) ||
    typeof row.institution_slug !== "string" ||
    !isTextOrNull(row.institutionDisplayName) ||
    !isTextOrNull(row.displayName) ||
    !isTextOrNull(row.homeOrg) ||
    !Array.isArray(row.roles) ||
    !row.roles.every(isRole)
  ) {
    throw new Error("myAccount: malformed row");
  }
  return {
    ok: true,
    value: {
      institution: { slug: row.institution_slug, displayName: row.institutionDisplayName },
      roles: Object.freeze([...(row.roles as MyAccountRole[])]),
      displayName: row.displayName,
      unit: unitOf(row.lektaProfile, row.homeOrg, row.institutionDisplayName),
    },
    userId: row.userId,
    institutionId: row.institutionId,
  };
}

export function createMyAccountReader(withActor: WithActor): MyAccountReader {
  return async (token) => {
    try {
      const rows = await withActor(token, async (tx) => (await tx.query<Row>(READ_SQL)).rows);
      return resultOf(rows);
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "ZD401") {
        return { ok: false, reason: "unauthenticated" };
      }
      throw error;
    }
  };
}

export function createJournalKeyReader(withActor: WithActor) {
  return (token: string) =>
    withActor(token, async (tx) => {
      const { rows } = await tx.query<{ secret: string | null }>(
        "SELECT app.my_journal_key() AS secret",
      );
      const secret = rows[0]?.secret;
      if (!secret) throw Object.assign(new Error("session ended"), { code: "ZD401" });
      if (!/^[0-9a-f]{64}$/.test(secret)) throw new Error("invalid journal key");
      return secret;
    });
}
