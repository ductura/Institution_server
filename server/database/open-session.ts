import { randomBytes } from "node:crypto";

import type { Pool } from "pg";

/**
 * The affiliation a login sends (SRV-1403), the shape of StaffAffiliation in
 * server/external/srce-auth/affiliation.ts, which this area does not import
 * (docs/server-map.md §2). The database checks the source and the scope again.
 */
export type OpenSessionAffiliation =
  | { source: "hrEduPersonAffiliation" | "eduPersonAffiliation" }
  | { source: "eduPersonScopedAffiliation"; scope: string };

/**
 * Opening a session at login (B-6, docs/BACKEND.md 4.3). Only the login
 * callback calls this, over its own login in ductus_auth: the web process
 * login (ductus_app) never holds identity.open_session, and this login never
 * reaches withActor, which refuses anything but a ductus_app member.
 */
export type OpenSessionInput = {
  issuer: string;
  subject: string;
  uniqueId: string;
  homeOrg: string;
  /** Both or neither (#757, O1); without both the stored name is removed. */
  givenName?: string;
  familyName?: string;
  /** The fact from the staff affiliation (DAN-304); false removes the right. */
  teacherEligible: boolean;
  /**
   * The affiliation the fact rests on (SRV-1403). The database gives the
   * right only when the source is one it knows and a scope, when there is
   * one, is the home organisation of the account's institution. Without it a
   * true fact is sent as an unscoped hrEduPersonAffiliation value, as before.
   */
  staffAffiliation?: OpenSessionAffiliation;
  /**
   * The student affiliation of this login (F4S-V4-STUDENT; hrEduPersonAffiliation
   * `student`). Only true keeps it; false or absent removes it, and without it
   * the database enrols the person in no course as a student.
   */
  studentEligible?: boolean;
  /**
   * The provider's session id (DAN-474). Only its SHA-256 is stored, on this
   * session; one the database finds invalid is left out and the login stands.
   */
  sid?: string;
  tokenHash: Buffer;
  /**
   * KONZ-UREDJAJ-TRAJNI-SRV: the SHA-256 of the device cookie the browser
   * presented, or null, and of a fresh value. The database keeps the
   * presented one only if it issued it, else it stores the fresh one.
   * Without a fresh one (callers that set no cookie, tests) a random hash
   * no browser holds is sent.
   */
  presentedDeviceHash?: Buffer | null;
  newDeviceHash?: Buffer;
  /**
   * IDE-F1-SRV-AAI-SCOPE: the scope of the home institution from the
   * verified eduPersonScopedAffiliation (server/identity/session/home-scope.ts),
   * kept with the session and the account as an opaque institution tag.
   * Null or absent stores NULL; the database stores NULL for any value that
   * is not a lower-case DNS name too, and never refuses the login for it.
   */
  homeScope?: string | null;
  /**
   * FAK-14-SRV: hrEduPersonPersistentID of the verified claims. The database
   * binds its hash to the account at the first login that carries it; from
   * then on a login with another one, or without one, is refused.
   */
  persistentId?: string;
};

/**
 * `refused` covers ZD403 (identity does not match the account), ZD422
 * (invalid input) and ZD503 (no institution for this home organisation):
 * the route shows them as one neutral message, so nobody learns which.
 * `conflict` is ZD409, a token hash already in use.
 */
export type OpenSessionResult =
  /** deviceKept: the presented device cookie was the database's; absent counts as not. */
  { ok: true; expires: Date; deviceKept?: boolean } | { ok: false; reason: "refused" | "conflict" };

export type OpenSession = (input: OpenSessionInput) => Promise<OpenSessionResult>;

const REFUSED = new Set(["ZD403", "ZD422", "ZD503"]);

// The role check runs in the same statement, before the function: a plain
// login (no SET ROLE) that is a member of ductus_auth, never of ductus_app,
// without SUPERUSER or BYPASSRLS. The CASE stops the call otherwise.
const OPEN_SESSION_SQL = `
SELECT CASE WHEN (SELECT NOT r.rolsuper AND NOT r.rolbypassrls
                         AND pg_catalog.pg_has_role(r.oid, 'ductus_auth', 'USAGE')
                         AND NOT pg_catalog.pg_has_role(r.oid, 'ductus_app', 'MEMBER')
                    FROM pg_catalog.pg_roles r
                   WHERE r.rolname = session_user AND session_user = current_user)
            THEN pg_catalog.to_jsonb(identity.open_session($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15))
       END AS opened`;

/** The source and scope open_session takes (its 9th and 10th arguments); both null for no affiliation. */
export function affiliationArguments(
  input: Pick<OpenSessionInput, "teacherEligible" | "staffAffiliation">,
): [string | null, string | null] {
  if (input.teacherEligible !== true) return [null, null];
  const affiliation: OpenSessionAffiliation = input.staffAffiliation ?? {
    source: "hrEduPersonAffiliation",
  };
  return [affiliation.source, "scope" in affiliation ? affiliation.scope : null];
}

export function createOpenSession(pool: Pick<Pool, "query">): OpenSession {
  return async function openSession(input) {
    try {
      const { rows } = await pool.query<{ opened: unknown }>(OPEN_SESSION_SQL, [
        input.issuer,
        input.subject,
        input.uniqueId,
        input.homeOrg,
        input.tokenHash,
        input.givenName ?? null,
        input.familyName ?? null,
        input.sid ?? null,
        ...affiliationArguments(input),
        input.studentEligible === true,
        input.presentedDeviceHash ?? null,
        input.newDeviceHash ?? randomBytes(32),
        input.homeScope ?? null,
        input.persistentId ?? null,
      ]);
      // The row of the two OUT parameters as JSON; its keys are the database's.
      const opened = (rows[0]?.opened ?? {}) as Record<string, unknown>;
      const expiresText = opened["expires"];
      const deviceKept = opened["device_kept"];
      const expires = new Date(typeof expiresText === "string" ? expiresText : Number.NaN);
      if (Number.isNaN(expires.getTime()) || typeof deviceKept !== "boolean") {
        throw new Error("openSession: the database connection is not a ductus_auth login");
      }
      return { ok: true, expires, deviceKept };
    } catch (error) {
      // Only the code is read: the message of these errors carries no input,
      // but nothing from the provider reaches a log either way.
      const code = (error as { code?: unknown }).code;
      if (typeof code === "string" && REFUSED.has(code)) return { ok: false, reason: "refused" };
      if (code === "ZD409") return { ok: false, reason: "conflict" };
      throw error;
    }
  };
}
