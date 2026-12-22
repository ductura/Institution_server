import type { Pool } from "pg";

import type { WithActor } from "./with-actor.ts";

// ARH-S7c (plan ARHITEKTURA-ULOGA, ductura/.github#232): the port of the
// one-time code that carries an operator's sign-in to Aplication_server.
// The code is issued over the session's own withActor
// (app.operator_aps_code_issue, ductus_app) and redeemed only over the
// ductus_auth login (identity.operator_aps_code_redeem), server to server.
// Only hashes reach the database; the code and the state never do.

export type OperatorApsCodeIssue =
  | { readonly status: "issued"; readonly expiresAt: Date }
  | { readonly status: "unauthenticated" | "forbidden" | "invalid" };

export type OperatorApsRedeemed = {
  /** The stable id of the operator's account. */
  readonly subject: string;
  readonly confirmedAt: Date;
  /** Never later than the expiry of the second-factor confirmation. */
  readonly expiresAt: Date;
};

export type OperatorApsCodes = {
  issue(token: string, codeHash: Buffer, stateHash: Buffer): Promise<OperatorApsCodeIssue>;
  /** The operator of an unused, unexpired code of this state, else null. */
  redeem(codeHash: Buffer, stateHash: Buffer): Promise<OperatorApsRedeemed | null>;
};

const ISSUE_REFUSED: ReadonlyMap<string, "unauthenticated" | "forbidden" | "invalid"> = new Map([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD422", "invalid"],
] as const);

// The role check runs in the same statement, before the function, as in
// institution-provisioning.ts: a plain login of ductus_auth, never of
// ductus_app, without SUPERUSER or BYPASSRLS. The CASE stops the call otherwise.
const REDEEM_SQL = `
SELECT g.allowed,
       CASE WHEN g.allowed THEN
         (SELECT pg_catalog.json_agg(pg_catalog.json_build_object(
                   'subject', r.subject, 'confirmedAt', r.confirmed_at,
                   'expiresAt', r.expires_at))
            FROM identity.operator_aps_code_redeem($1::bytea, $2::bytea) r)
       END AS rows
  FROM (SELECT (SELECT NOT r.rolsuper AND NOT r.rolbypassrls
                       AND pg_catalog.pg_has_role(r.oid, 'ductus_auth', 'USAGE')
                       AND NOT pg_catalog.pg_has_role(r.oid, 'ductus_app', 'MEMBER')
                  FROM pg_catalog.pg_roles r
                 WHERE r.rolname = session_user AND session_user = current_user) AS allowed) g`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const isHash = (value: Buffer): boolean => Buffer.isBuffer(value) && value.length === 32;

function dateOf(value: unknown): Date {
  const date = typeof value === "string" || value instanceof Date ? new Date(value) : undefined;
  if (date === undefined || Number.isNaN(date.getTime())) {
    throw new Error("operatorApsCodes: malformed time");
  }
  return date;
}

export function createOperatorApsCodes(
  withActor: WithActor,
  auth: () => Pick<Pool, "query">,
): OperatorApsCodes {
  return {
    async issue(token, codeHash, stateHash) {
      if (!isHash(codeHash) || !isHash(stateHash)) return { status: "invalid" };
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<{ expires_at: unknown }>(
            "SELECT app.operator_aps_code_issue($1::bytea, $2::bytea) AS expires_at",
            [codeHash, stateHash],
          );
          if (rows.length !== 1) throw new Error("operatorApsCodes: malformed issue");
          return { status: "issued" as const, expiresAt: dateOf(rows[0]?.expires_at) };
        });
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        const status = typeof code === "string" ? ISSUE_REFUSED.get(code) : undefined;
        if (status !== undefined) return { status };
        throw error;
      }
    },

    async redeem(codeHash, stateHash) {
      if (!isHash(codeHash) || !isHash(stateHash)) return null;
      const { rows } = await auth().query<{ allowed: unknown; rows: unknown }>(REDEEM_SQL, [
        codeHash,
        stateHash,
      ]);
      if (rows.length !== 1 || rows[0]?.allowed !== true) {
        throw new Error("operatorApsCodes: the database connection is not a ductus_auth login");
      }
      const found = rows[0].rows;
      if (found === null) return null;
      if (!Array.isArray(found) || found.length !== 1) {
        throw new Error("operatorApsCodes: malformed redemption");
      }
      const row = found[0] as { subject?: unknown; confirmedAt?: unknown; expiresAt?: unknown };
      if (typeof row.subject !== "string" || !UUID_RE.test(row.subject)) {
        throw new Error("operatorApsCodes: malformed subject");
      }
      return {
        subject: row.subject,
        confirmedAt: dateOf(row.confirmedAt),
        expiresAt: dateOf(row.expiresAt),
      };
    },
  };
}
