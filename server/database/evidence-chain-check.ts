// EVID-ULOGE-BAZE: the database side of the worker's nightly chain check.
//
// - The main database: app.worker_record_chain_check(slot) under the worker's
//   login (migration 20261221660000) checks that no process login reaches the
//   evidence owner and that the chain of every evidence package holds, stores
//   the counts for the slot and returns how many problems it found. A second
//   call for the same slot answers the stored count.
// - The logs database: public.log_chain_verify() and
//   public.log_owner_separation_problems() under the reader's login (logs
//   migration 20261118030000); both give one row per problem, so the answer is
//   their row counts.
//
// The answer is a count or a closed code, never a row, an id or the driver's
// text.
import { count } from "./open-work.ts";
import { exactRows } from "./pending-receipt-queue.ts";

export type ChainCheckUnavailable = {
  status: "unavailable";
  reason: "request_invalid" | "row_malformed" | "database_error";
};

export type EvidenceChainCheckResult =
  { status: "checked"; problems: number } | ChainCheckUnavailable;

export type LogsChainCheckResult =
  { status: "checked"; chain: number; separation: number } | ChainCheckUnavailable;

export type EvidenceChainCheck = {
  /** Checks the slot that starts at `slot` (once; later calls answer the stored count). */
  record(slot: Date): Promise<EvidenceChainCheckResult>;
};

export type LogsChainCheck = {
  check(): Promise<LogsChainCheckResult>;
};

/** The one method of a pool the checks use (a pg Pool has it). */
export type ChainCheckQuery = {
  query(text: string, values: unknown[]): Promise<unknown>;
};

async function run(db: ChainCheckQuery, text: string, values: unknown[]): Promise<unknown> {
  try {
    return await db.query(text, values);
  } catch {
    // The driver's message can carry the connection string; only the code leaves.
    return undefined;
  }
}

const RECORD_SQL = "SELECT app.worker_record_chain_check($1::timestamptz)::text AS problems";
const LOGS_SQL = `SELECT (SELECT count(*) FROM public.log_chain_verify())::text AS chain,
       (SELECT count(*) FROM public.log_owner_separation_problems())::text AS separation`;

const unavailable = (reason: ChainCheckUnavailable["reason"]): ChainCheckUnavailable => ({
  status: "unavailable",
  reason,
});

/** The main database's check over the worker's pool. */
export function createEvidenceChainCheck(db: ChainCheckQuery): EvidenceChainCheck {
  return {
    async record(slot) {
      if (!(slot instanceof Date) || !Number.isFinite(slot.getTime()))
        return unavailable("request_invalid");
      const answer = await run(db, RECORD_SQL, [slot.toISOString()]);
      if (answer === undefined) return unavailable("database_error");
      const rows = exactRows(answer, ["problems"]);
      if (rows === null || rows.length !== 1) return unavailable("row_malformed");
      const problems = count(rows[0]!.problems);
      return problems === null ? unavailable("row_malformed") : { status: "checked", problems };
    },
  };
}

/** The logs database's check over the reader's pool. */
export function createLogsChainCheck(db: ChainCheckQuery): LogsChainCheck {
  return {
    async check() {
      const answer = await run(db, LOGS_SQL, []);
      if (answer === undefined) return unavailable("database_error");
      const rows = exactRows(answer, ["chain", "separation"]);
      if (rows === null || rows.length !== 1) return unavailable("row_malformed");
      const chain = count(rows[0]!.chain);
      const separation = count(rows[0]!.separation);
      return chain === null || separation === null
        ? unavailable("row_malformed")
        : { status: "checked", chain, separation };
    },
  };
}
