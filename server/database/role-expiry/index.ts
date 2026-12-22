// PRISTUP-ROK-SRV: the end date of a role, only through app.set_role_expiry (migration
// 20261224310000_role_expiry_route.sql). The RPC decides who may (a confirmed administrator in
// force of the session's institution, never for their own role) and raises ZD401, ZD403, ZD404,
// ZD409 or ZD422; this file only checks the shape of its one row.
import type { WithActor } from "../index.ts";

const EXPIRY_SQL = `SELECT app.set_role_expiry($1, $2, $3::timestamptz, $4) AS changed`;

export function createRoleExpiryStore(withActor: WithActor) {
  return {
    setExpiry: (
      token: string,
      userId: string,
      role: "teacher" | "admin",
      expiresAt: string | null,
      reason: string | null,
    ) =>
      withActor(token, async (tx): Promise<boolean> => {
        const { rows } = await tx.query<Record<string, unknown>>(EXPIRY_SQL, [
          userId,
          role,
          expiresAt,
          reason,
        ]);
        const row = rows[0];
        if (rows.length !== 1 || row === undefined || typeof row.changed !== "boolean") {
          throw new Error("invalid role expiry result");
        }
        return row.changed;
      }),
  };
}

export type RoleExpiryStore = ReturnType<typeof createRoleExpiryStore>;
