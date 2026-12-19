// POST-SRV-ODSUTNOST: migration 20261225330000. The signed-in person's own away period and note
// (identity.my_away, identity.set_my_away). The database is the guard: the owner alone, from the
// session, never from the body (forced RLS on identity.user_away). Refusals are outcomes, never
// thrown: ZD401 unauthorized, ZD422 invalid_input (and an escaped NUL or a lone surrogate, which
// PostgreSQL refuses itself). Any other error, and an answer the database does not promise, is
// thrown.
import type { WithActor } from "../index.ts";

export type AwayPeriod = {
  readonly startsAt: string;
  readonly endsAt: string;
  readonly note: string;
};

/** The period while it has not ended (null otherwise), and whether it holds now. */
export type AwayState = { readonly away: AwayPeriod | null; readonly active: boolean };

export type AwayResult =
  | { readonly status: "ok"; readonly state: AwayState }
  | { readonly status: "unauthorized" | "invalid_input" };

export type AwayPort = {
  /** The caller's own period. */
  read(token: string): Promise<AwayResult>;
  /** Sets the caller's own period; null clears it. */
  write(token: string, period: AwayPeriod | null): Promise<AwayResult>;
};

const READ_SQL = `SELECT starts_at AS "startsAt", ends_at AS "endsAt", note, active
  FROM identity.my_away()`;
const WRITE_SQL = `SELECT starts_at AS "startsAt", ends_at AS "endsAt", note, active
  FROM identity.set_my_away($1::timestamptz, $2::timestamptz, $3::text)`;

type Row = Readonly<Record<string, unknown>>;

const invalid = () => new Error("Invalid away response");

const instantOf = (value: unknown): string => {
  const at =
    value instanceof Date ? value : typeof value === "string" ? new Date(value) : undefined;
  if (at === undefined || !Number.isFinite(at.getTime())) throw invalid();
  return at.toISOString();
};

/** No row: no period. One row: the period. More, or a malformed one, is thrown. */
function stateOf(rows: readonly Row[]): AwayState {
  if (rows.length === 0) return { away: null, active: false };
  const row = rows.length === 1 ? rows[0] : undefined;
  if (row === undefined || typeof row.note !== "string" || typeof row.active !== "boolean") {
    throw invalid();
  }
  return {
    away: { startsAt: instantOf(row.startsAt), endsAt: instantOf(row.endsAt), note: row.note },
    active: row.active,
  };
}

// 22008 is a date out of range (2026-02-30 passes the contract's Instant shape and reaches the
// database), 22007 a malformed one: both are the caller's input, so 422, never 503.
const INPUT_REFUSALS = new Set(["ZD422", "22P05", "22P02", "22008", "22007"]);

async function guarded(run: () => Promise<AwayState>): Promise<AwayResult> {
  try {
    return { status: "ok", state: await run() };
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === "ZD401") return { status: "unauthorized" };
    if (typeof code === "string" && INPUT_REFUSALS.has(code)) return { status: "invalid_input" };
    throw error;
  }
}

export function createAwayPort(withActor: WithActor): AwayPort {
  return {
    read: (token) =>
      guarded(() => withActor(token, async (tx) => stateOf((await tx.query<Row>(READ_SQL)).rows))),
    write: (token, period) =>
      guarded(() =>
        withActor(token, async (tx) =>
          stateOf(
            (
              await tx.query<Row>(WRITE_SQL, [
                period?.startsAt ?? null,
                period?.endsAt ?? null,
                period?.note ?? null,
              ])
            ).rows,
          ),
        ),
      ),
  };
}
