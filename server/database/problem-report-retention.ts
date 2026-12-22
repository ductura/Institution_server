// PIL-PRIJAVA-PROBLEMA-SRV (owner decision 11. 12. 2026.): the worker
// process's call of identity.purge_problem_reports (migration 20261222160000)
// over the retention login (RETENTION_DATABASE_URL, a member of
// ductus_retention only; registry.ts). The port of purgeProblemReportsJob in
// server/support: the worker's composition registers that job with this port.
//
// It lives outside server/database/queue on purpose: no production file may
// import that folder (registry-boundary.test.ts), so the schedule's port
// (queue/schedule/problem-reports.ts) cannot reach the worker process.
//
// `purge` is one statement on the pool. `count` runs the same call inside a
// transaction it always rolls back, on one borrowed connection, so the dry
// run counts exactly what the purge would delete and keeps every row. Errors
// are closed codes, never database text: ZD422 (a cut inside the 180 days, or
// none) `invalid_cut`, a row of another shape `invalid_count`, anything else
// `purge_unavailable`.
import type pg from "pg";

/** The pool of the retention login: one statement, or one borrowed connection. */
export type RetentionPool = Pick<pg.Pool, "query" | "connect">;

export type ProblemReportRetentionCode = "invalid_cut" | "invalid_count" | "purge_unavailable";

/** A refused call, by a closed code only. */
export class ProblemReportRetentionError extends Error {
  readonly code: ProblemReportRetentionCode;
  constructor(code: ProblemReportRetentionCode) {
    super(code);
    this.name = "ProblemReportRetentionError";
    this.code = code;
  }
}

/** The shape of server/support's ProblemReportsPort. */
export type ProblemReportRetention = {
  /** Deletes the reports sent before `before`, with their state trail, and returns how many. */
  purge(before: Date): Promise<number>;
  /** How many reports `purge(before)` would delete now. Deletes nothing. */
  count(before: Date): Promise<number>;
};

export const PURGE_PROBLEM_REPORTS_SQL =
  "SELECT identity.purge_problem_reports($1::timestamptz) AS deleted";

function refusal(thrown: unknown): ProblemReportRetentionError {
  if (thrown instanceof ProblemReportRetentionError) return thrown;
  let code: unknown;
  try {
    code = thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    code = undefined;
  }
  return new ProblemReportRetentionError(code === "ZD422" ? "invalid_cut" : "purge_unavailable");
}

function cutOf(before: Date): string {
  const time = before instanceof Date ? before.getTime() : Number.NaN;
  if (!Number.isFinite(time)) throw new ProblemReportRetentionError("invalid_cut");
  return before.toISOString();
}

function deletedOf(rows: readonly Record<string, unknown>[]): number {
  const deleted: unknown = rows.length === 1 ? rows[0]?.["deleted"] : undefined;
  if (typeof deleted !== "number" || !Number.isSafeInteger(deleted) || deleted < 0)
    throw new ProblemReportRetentionError("invalid_count");
  return deleted;
}

export function createProblemReportRetention(pool: RetentionPool): ProblemReportRetention {
  return createRetentionPort(pool, PURGE_PROBLEM_REPORTS_SQL);
}

/**
 * The port over one purge function of the database: `sql` takes the cut as $1 and answers one
 * integer column `deleted`. The purge of request keys (request-key-retention.ts) uses it too.
 */
export function createRetentionPort(pool: RetentionPool, sql: string): ProblemReportRetention {
  return {
    async purge(before) {
      const cut = cutOf(before);
      try {
        const { rows } = await pool.query(sql, [cut]);
        return deletedOf(rows);
      } catch (thrown) {
        throw refusal(thrown);
      }
    },
    async count(before) {
      const cut = cutOf(before);
      let client: pg.PoolClient;
      try {
        client = await pool.connect();
      } catch (thrown) {
        throw refusal(thrown);
      }
      let broken = false;
      try {
        await client.query("BEGIN");
        const { rows } = await client.query(sql, [cut]);
        return deletedOf(rows);
      } catch (thrown) {
        throw refusal(thrown);
      } finally {
        try {
          await client.query("ROLLBACK");
        } catch {
          broken = true;
        }
        client.release(broken);
      }
    },
  };
}
