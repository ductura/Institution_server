// PRISTUP-ODLAZAK-SRV: a person leaves the institution, only through app.offboard_person
// (migration 20261224160000_person_offboarding.sql). The RPC decides who may (a confirmed
// administrator in office of the session's institution, never for themself) and raises ZD401,
// ZD403, ZD404 or ZD422; this file only checks the shape of its one row.
import type { WithActor } from "../index.ts";

export type OffboardingOutcome = {
  readonly offboardingId: string | null;
  readonly revokedRoles: number;
  readonly closedSessions: number;
};

const OFFBOARD_SQL = `SELECT offboarding_id AS "offboardingId", revoked_roles AS "revokedRoles",
       closed_sessions AS "closedSessions"
  FROM app.offboard_person($1, $2)`;

export function createPersonOffboardingStore(withActor: WithActor) {
  return {
    offboard: (token: string, userId: string, reason: string) =>
      withActor(token, async (tx): Promise<OffboardingOutcome> => {
        const { rows } = await tx.query<Record<string, unknown>>(OFFBOARD_SQL, [userId, reason]);
        const row = rows[0];
        if (
          rows.length !== 1 ||
          row === undefined ||
          !(row.offboardingId === null || typeof row.offboardingId === "string") ||
          !Number.isInteger(row.revokedRoles) ||
          !Number.isInteger(row.closedSessions)
        ) {
          throw new Error("invalid person offboarding result");
        }
        return {
          offboardingId: row.offboardingId,
          revokedRoles: row.revokedRoles as number,
          closedSessions: row.closedSessions as number,
        };
      }),
  };
}

export type PersonOffboardingStore = ReturnType<typeof createPersonOffboardingStore>;
