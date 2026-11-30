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

// FUN-ASISTENT-POVRATNA-SRV2 (Daniel 29. 11. 2026., FUN2-P4): a teacher of the
// assignment's course reads (app.assignment_practice_feedback_read) and sets
// (app.assignment_practice_feedback_switch) the switch of that feedback, off by
// default. The database refuses anyone but a teacher of the course, an unknown
// and a mentorship assignment with ZD403, read here as not_found (C-23); an
// assignment that is not a practice one (and a null value) with ZD422,
// invalid_input; the read returns is_practice, so a non-practice assignment is
// invalid_input there too. An id that is not a lowercase uuid is never sent.
export type PracticeFeedbackSwitch =
  | { readonly status: "read"; readonly enabled: boolean }
  | { readonly status: "unauthorized" | "not_found" | "invalid_input" };

export type PracticeFeedbackSwitchPort = {
  /** A teacher of the course reads it; only on a practice assignment. */
  read(token: string, assignmentId: string): Promise<PracticeFeedbackSwitch>;
  /** A teacher of the course sets it; the state in force again writes nothing. */
  set(token: string, assignmentId: string, enabled: boolean): Promise<PracticeFeedbackSwitch>;
};

const SWITCH_READ_SQL = `SELECT is_practice AS "isPractice", enabled FROM app.assignment_practice_feedback_read($1::uuid)`;
const SWITCH_SET_SQL = `SELECT enabled FROM app.assignment_practice_feedback_switch($1::uuid, $2::boolean)`;
const INVALID_SWITCH = "Invalid practice feedback switch response";

type SwitchRow = { isPractice?: unknown; enabled?: unknown };

/** ZD401 no session, ZD403 no relation (C-23), ZD422 not a practice assignment. */
function refusalOf(code: unknown): "unauthorized" | "not_found" | "invalid_input" | undefined {
  if (code === "ZD401") return "unauthorized";
  if (code === "ZD403") return "not_found";
  if (code === "ZD422") return "invalid_input";
  return undefined;
}

async function refused(
  run: () => Promise<PracticeFeedbackSwitch>,
): Promise<PracticeFeedbackSwitch> {
  try {
    return await run();
  } catch (error) {
    const status = refusalOf((error as { code?: unknown } | null)?.code);
    if (status !== undefined) return { status };
    throw error;
  }
}

export function createPracticeFeedbackSwitchPort(withActor: WithActor): PracticeFeedbackSwitchPort {
  return {
    async read(token, assignmentId) {
      if (!LOWER_UUID.test(assignmentId)) return { status: "not_found" };
      return refused(() =>
        withActor(token, async (tx) => {
          const rows = (await tx.query<SwitchRow>(SWITCH_READ_SQL, [assignmentId])).rows;
          const row = rows.length === 1 ? rows[0] : undefined;
          if (row === undefined || typeof row.isPractice !== "boolean")
            throw new Error(INVALID_SWITCH);
          if (!row.isPractice) return { status: "invalid_input" as const };
          if (typeof row.enabled !== "boolean") throw new Error(INVALID_SWITCH);
          return { status: "read" as const, enabled: row.enabled };
        }),
      );
    },
    async set(token, assignmentId, enabled) {
      if (!LOWER_UUID.test(assignmentId)) return { status: "not_found" };
      return refused(() =>
        withActor(token, async (tx) => {
          const rows = (await tx.query<SwitchRow>(SWITCH_SET_SQL, [assignmentId, enabled])).rows;
          const row = rows.length === 1 ? rows[0] : undefined;
          if (row === undefined || row.enabled !== enabled) throw new Error(INVALID_SWITCH);
          return { status: "read" as const, enabled: row.enabled };
        }),
      );
    },
  };
}
