// MI-ALATI-SRV (Ductus#2064): the trail of the network engineer's tools
// (migration 20261221820000_network_tools.sql). Who may run or read a tool is
// the database's: an account with a network engineer appointment in force in
// its own institution, or a confirmed administrator of it. ZD401, ZD403, ZD404, ZD422 and ZD429 become refusals;
// anything else, or a row outside its class, is "unavailable".
// OP-PRAVA-ALATI (migration 20261222050000_network_tool_repair_admin.sql): a
// repair (cache_clear) only for the administrator; the list says in which role
// the caller reads it, so the route can say which tools the caller may run.
import type { WithActor } from "../index.ts";

const TOOLS = ["connection_check", "cache_clear"] as const;
const OUTCOMES = ["completed", "failed"] as const;
const ACTOR_ROLES = ["institution_admin", "network_engineer"] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_COUNT = 1_000_000_000;

export type NetworkToolId = (typeof TOOLS)[number];
export type NetworkToolOutcome = (typeof OUTCOMES)[number];
/** Which of the two the caller was; the administrator wins when both hold. */
export type NetworkToolActorRole = (typeof ACTOR_ROLES)[number];

export type NetworkToolRunRow = {
  readonly runId: string;
  readonly tool: NetworkToolId;
  readonly actorId: string;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly outcome: NetworkToolOutcome | null;
  readonly resultCount: number | null;
};

type Refusal = {
  readonly status:
    "unauthenticated" | "forbidden" | "not_found" | "invalid" | "rate_limited" | "unavailable";
};

export type NetworkToolTrail = {
  /** Records the start of a run; the tool runs only after "ok". */
  begin(
    token: string,
    tool: NetworkToolId,
  ): Promise<
    | {
        status: "ok";
        runId: string;
        startedAt: string;
        actorId: string;
        institutionId: string;
        actorRole: NetworkToolActorRole;
      }
    | Refusal
  >;
  /** Records the outcome of the caller's own unfinished run, once. */
  finish(
    token: string,
    runId: string,
    outcome: NetworkToolOutcome,
    resultCount: number | null,
  ): Promise<{ status: "ok"; finishedAt: string } | Refusal>;
  /**
   * At most `limit` runs of the caller's institution, newest first; `truncated`
   * when more exist; `actorRole` the role the caller acts in for the tools.
   */
  list(
    token: string,
    limit: number,
  ): Promise<
    | {
        status: "ok";
        runs: NetworkToolRunRow[];
        truncated: boolean;
        actorRole: NetworkToolActorRole;
      }
    | Refusal
  >;
};

const REFUSALS = new Map<unknown, Refusal["status"]>([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
  ["ZD422", "invalid"],
  ["ZD429", "rate_limited"],
]);

function refusal(error: unknown): Refusal {
  let code: unknown;
  try {
    code = error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    code = undefined;
  }
  return { status: REFUSALS.get(code) ?? "unavailable" };
}

const member = <T extends string>(values: readonly T[], value: unknown): value is T =>
  typeof value === "string" && (values as readonly string[]).includes(value);

function instant(value: unknown): string | undefined {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : undefined;
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_COUNT;

function runOf(row: Record<string, unknown>): NetworkToolRunRow | undefined {
  const startedAt = instant(row.startedAt);
  const finishedAt = row.finishedAt === null ? null : instant(row.finishedAt);
  if (
    typeof row.runId !== "string" ||
    !UUID.test(row.runId) ||
    typeof row.actorId !== "string" ||
    !UUID.test(row.actorId) ||
    !member(TOOLS, row.tool) ||
    startedAt === undefined ||
    finishedAt === undefined ||
    !(row.outcome === null || member(OUTCOMES, row.outcome)) ||
    (finishedAt === null) !== (row.outcome === null) ||
    !(row.resultCount === null || isCount(row.resultCount)) ||
    (finishedAt === null && row.resultCount !== null)
  ) {
    return undefined;
  }
  return {
    runId: row.runId,
    tool: row.tool,
    actorId: row.actorId,
    startedAt,
    finishedAt,
    outcome: row.outcome,
    resultCount: row.resultCount,
  };
}

const BEGIN_SQL =
  'SELECT run_id AS "runId", started_at AS "startedAt", user_id AS "actorId", institution_id AS "institutionId", actor_role AS "actorRole" FROM app.network_tool_begin($1)';
const FINISH_SQL = 'SELECT finished_at AS "finishedAt" FROM app.network_tool_finish($1, $2, $3)';
const CALLER_SQL = 'SELECT actor_role AS "actorRole" FROM app.network_tool_caller()';
const LIST_SQL = `SELECT run_id AS "runId", user_id AS "actorId", tool, started_at AS "startedAt",
       finished_at AS "finishedAt", outcome, result_count AS "resultCount"
  FROM app.network_tool_runs($1)`;

async function query(
  withActor: WithActor,
  token: string,
  sql: string,
  values: readonly unknown[],
): Promise<readonly Record<string, unknown>[] | Refusal> {
  try {
    const { rows } = await withActor(token, (tx) =>
      tx.query<Record<string, unknown>>(sql, [...values]),
    );
    return rows;
  } catch (error) {
    return refusal(error);
  }
}

/** The caller's role and the runs, in one transaction of the caller. */
async function listQuery(
  withActor: WithActor,
  token: string,
  limit: number,
): Promise<
  { caller: readonly Record<string, unknown>[]; runs: readonly Record<string, unknown>[] } | Refusal
> {
  try {
    return await withActor(token, async (tx) => {
      const caller = await tx.query<Record<string, unknown>>(CALLER_SQL, []);
      const runs = await tx.query<Record<string, unknown>>(LIST_SQL, [limit]);
      return { caller: caller.rows, runs: runs.rows };
    });
  } catch (error) {
    return refusal(error);
  }
}

const isRefusal = (value: readonly Record<string, unknown>[] | Refusal): value is Refusal =>
  !Array.isArray(value);

export function createNetworkToolTrail(withActor: WithActor): NetworkToolTrail {
  return {
    async begin(token, tool) {
      if (!member(TOOLS, tool)) return { status: "invalid" };
      const rows = await query(withActor, token, BEGIN_SQL, [tool]);
      if (isRefusal(rows)) return rows;
      if (rows.length !== 1) return { status: "unavailable" };
      const { runId, actorId, institutionId, actorRole } = rows[0]!;
      const startedAt = instant(rows[0]!.startedAt);
      if (
        typeof runId !== "string" ||
        !UUID.test(runId) ||
        typeof actorId !== "string" ||
        !UUID.test(actorId) ||
        typeof institutionId !== "string" ||
        !UUID.test(institutionId) ||
        !member(ACTOR_ROLES, actorRole) ||
        startedAt === undefined
      ) {
        return { status: "unavailable" };
      }
      return { status: "ok", runId, startedAt, actorId, institutionId, actorRole };
    },

    async finish(token, runId, outcome, resultCount) {
      if (
        !UUID.test(runId) ||
        !member(OUTCOMES, outcome) ||
        !(resultCount === null || isCount(resultCount))
      ) {
        return { status: "invalid" };
      }
      const rows = await query(withActor, token, FINISH_SQL, [runId, outcome, resultCount]);
      if (isRefusal(rows)) return rows;
      if (rows.length !== 1) return { status: "unavailable" };
      const finishedAt = instant(rows[0]!.finishedAt);
      if (finishedAt === undefined) return { status: "unavailable" };
      return { status: "ok", finishedAt };
    },

    async list(token, limit) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) return { status: "invalid" };
      const read = await listQuery(withActor, token, limit + 1);
      if ("status" in read) return read;
      if (read.caller.length !== 1) return { status: "unavailable" };
      const actorRole = read.caller[0]!.actorRole;
      if (!member(ACTOR_ROLES, actorRole)) return { status: "unavailable" };
      const rows = read.runs;
      const runs: NetworkToolRunRow[] = [];
      for (const row of rows.slice(0, limit)) {
        const run = runOf(row);
        if (run === undefined) return { status: "unavailable" };
        runs.push(run);
      }
      return { status: "ok", runs, truncated: rows.length > limit, actorRole };
    },
  };
}
