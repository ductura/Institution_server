// FUN-ASISTENT-POVRATNA-SRV (Daniel 29. 11. 2026., FUN2-P4 to P7): whether
// the assistant's feedback on a practice assignment is open now for a student
// of it (app.my_practice_feedback_available, migration 20261221150000): a
// practice assignment with the teacher's switch on, a policy that is not
// prohibited and not "summary only", a published cost configuration and the
// course's assistant switched on. Anyone else, an unknown and a malformed
// assignment are the same not_found (C-23); an id that is not a lowercase uuid
// is never sent. Who asks comes only from the session token. A row the port
// cannot vouch for throws, so the route answers 503.
import type { WithActor } from "../index.ts";

export type PracticeFeedbackAvailability =
  | { readonly status: "read"; readonly available: boolean }
  | { readonly status: "unauthorized" | "not_found" };

export type PracticeFeedbackPort = {
  available(token: string, assignmentId: string): Promise<PracticeFeedbackAvailability>;
};

const AVAILABLE_SQL = `SELECT outcome, available FROM app.my_practice_feedback_available($1::uuid)`;
const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const INVALID = "Invalid practice feedback response";

type Row = { outcome?: unknown; available?: unknown };

export function createPracticeFeedbackPort(withActor: WithActor): PracticeFeedbackPort {
  return {
    async available(token, assignmentId) {
      if (!LOWER_UUID.test(assignmentId)) return { status: "not_found" };
      try {
        return await withActor(token, async (tx) => {
          const rows = (await tx.query<Row>(AVAILABLE_SQL, [assignmentId])).rows;
          const row = rows.length === 1 ? rows[0] : undefined;
          if (row === undefined) throw new Error(INVALID);
          if (row.outcome === "not_found" && row.available === null)
            return { status: "not_found" as const };
          if (row.outcome !== "found" || typeof row.available !== "boolean")
            throw new Error(INVALID);
          return { status: "read" as const, available: row.available };
        });
      } catch (error) {
        // The function raises only ZD401 (no session); anything else is a
        // database the port cannot vouch for.
        if ((error as { code?: unknown } | null)?.code === "ZD401")
          return { status: "unauthorized" };
        throw error;
      }
    },
  };
}
