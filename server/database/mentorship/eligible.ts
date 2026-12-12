import type { ActorTransaction, WithActor } from "../index.ts";

// SRV-MENTOR-PRAVO (Daniel 12. 12. 2026.): whether the caller may ask for a
// mentor, the last year of an undergraduate or integrated programme or a
// graduate one. ZD401 without a session; only the boolean leaves the database.
const ELIGIBLE_SQL = "SELECT app.actor_mentorship_eligible() AS eligible";

/** The code of the refusal of a caller who may not ask for a mentor. */
export const MENTORSHIP_NOT_ELIGIBLE = "mentorship_not_eligible";

/**
 * Throws an error with code MENTORSHIP_NOT_ELIGIBLE unless the caller of this
 * transaction may ask for a mentor; the caller runs it in the transaction of
 * the read or the request it guards.
 */
export async function requireMentorshipEligible(tx: ActorTransaction): Promise<void> {
  const { rows } = await tx.query<{ eligible: unknown }>(ELIGIBLE_SQL);
  const eligible = rows.length === 1 ? rows[0]!.eligible : undefined;
  if (typeof eligible !== "boolean")
    throw new Error("mentorship eligibility: expected one boolean");
  if (!eligible) {
    throw Object.assign(new Error("mentorship not eligible"), { code: MENTORSHIP_NOT_ELIGIBLE });
  }
}

/** Whether the caller of `token` may ask for a mentor; profile.me.get reads it. */
export type MentorshipEligibilityReader = (token: string) => Promise<boolean>;

export function createMentorshipEligibilityReader(
  withActor: WithActor,
): MentorshipEligibilityReader {
  return (token) =>
    withActor(token, async (tx) => {
      const { rows } = await tx.query<{ eligible: unknown }>(ELIGIBLE_SQL);
      const eligible = rows.length === 1 ? rows[0]!.eligible : undefined;
      if (typeof eligible !== "boolean") {
        throw new Error("mentorship eligibility: expected one boolean");
      }
      return eligible;
    });
}
