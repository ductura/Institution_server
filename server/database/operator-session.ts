import { createHash } from "node:crypto";

import type { Pool } from "pg";

import type { WebAuthnCredentials } from "./webauthn-credentials.ts";
import type { WithActor } from "./with-actor.ts";

/** Called only after verifyAssertion, over the separate ductus_auth login. */
export type ConfirmWebAuthnSession = WebAuthnCredentials["use"];
export type OperatorSessionState =
  "not_listed" | "unconfirmed" | "confirmed" | "unauthenticated" | "unavailable";

const CONFIRM_SQL = `
SELECT CASE WHEN (SELECT NOT r.rolsuper AND NOT r.rolbypassrls
                         AND pg_catalog.pg_has_role(r.oid, 'ductus_auth', 'USAGE')
                         AND NOT pg_catalog.pg_has_role(r.oid, 'ductus_app', 'MEMBER')
                    FROM pg_catalog.pg_roles r
                   WHERE r.rolname=session_user AND session_user=current_user)
            THEN identity.confirm_webauthn_session($1::bytea,$2::bytea,$3::bigint)
       END AS confirmed`;
const REFUSED: ReadonlyMap<
  string,
  "unauthenticated" | "forbidden" | "counter_not_increased" | "invalid"
> = new Map([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD409", "counter_not_increased"],
  ["ZD422", "invalid"],
] as const);

export function createConfirmWebAuthnSession(pool: Pick<Pool, "query">): ConfirmWebAuthnSession {
  return async (token, credentialId, signCount) => {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(token)) return { status: "unauthenticated" };
    if (!Number.isSafeInteger(signCount) || signCount < 0 || signCount > 2 ** 32 - 1)
      return { status: "invalid" };
    try {
      const { rows } = await pool.query<{ confirmed: unknown }>(CONFIRM_SQL, [
        createHash("sha256").update(token).digest(),
        credentialId,
        String(signCount),
      ]);
      return rows.length === 1 && rows[0]?.confirmed === true
        ? { status: "used" }
        : { status: "unavailable", reason: "use_malformed" };
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      const status = typeof code === "string" ? REFUSED.get(code) : undefined;
      if (status !== undefined) return { status };
      throw error;
    }
  };
}

/** One fresh transaction per policy read; ended sessions never use a cache. */
export function createOperatorSessionReader(withActor: WithActor) {
  return async (token: string): Promise<OperatorSessionState> => {
    try {
      return await withActor(token, async (tx) => {
        const { rows } = await tx.query<{ state: unknown }>(
          "SELECT app.operator_session_state() AS state",
        );
        const state = rows.length === 1 ? rows[0]?.state : undefined;
        return state === "confirmed" || state === "unconfirmed" || state === "not_listed"
          ? state
          : "unavailable";
      });
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "ZD401") return "unauthenticated";
      throw error;
    }
  };
}
