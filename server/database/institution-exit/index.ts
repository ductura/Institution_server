// PRAVO-IZVOZ-USTANOVA, plan M10.6-P02 (Ductus#2071 c.7641121757): the state
// of an institution's exit and the one operator reader of all data of one
// institution (migration 20261223030000_institution_exit.sql). Who may call
// (the platform operator) and which rows leave is the database's; this
// adapter only maps rows and refusals. ZD401, ZD403, ZD404, ZD409 and ZD422
// become refusals; anything else, or a row outside its class, is
// "unavailable".
import type { WithActor } from "../index.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const STATES = ["requested", "running", "ready", "handed_over", "failed"] as const;
const FAILURES = ["read_failed", "storage_failed", "manifest_invalid"] as const;
/** schema.table, lowercase, as the source list of the database names them. */
const SOURCE = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;

/** The most rows one page of the reader carries (the database refuses more). */
export const INSTITUTION_EXIT_PAGE_ROWS = 1000;

export type InstitutionExitState = (typeof STATES)[number];
export type InstitutionExitFailure = (typeof FAILURES)[number];

export type InstitutionExitRow = {
  readonly exitId: string;
  readonly institutionId: string;
  readonly writtenRequestRef: string;
  readonly recipientLabel: string;
  readonly state: InstitutionExitState;
  readonly requestedBy: string;
  readonly requestedAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly manifestSha256: string | null;
  readonly failureCode: InstitutionExitFailure | null;
};

export type InstitutionExitSource = { readonly source: string; readonly dataClass: number };

/** One row of a source: its key (for the next page) and the row as the database wrote its JSON. */
export type InstitutionExitDataRow = { readonly key: readonly unknown[]; readonly json: string };

export type InstitutionExitRefusal = {
  readonly status:
    "unauthenticated" | "forbidden" | "not_found" | "conflict" | "invalid" | "unavailable";
};

type Ok<T> = { readonly status: "ok" } & T;

export type InstitutionExitStore = {
  /** The operator records the institution's written request. */
  request(
    token: string,
    input: { institutionId: string; writtenRequestRef: string; recipientLabel: string },
  ): Promise<Ok<{ exit: InstitutionExitRow }> | InstitutionExitRefusal>;
  /** At most `limit` exits, newest first; `truncated` when more exist. */
  list(
    token: string,
    limit: number,
  ): Promise<Ok<{ exits: InstitutionExitRow[]; truncated: boolean }> | InstitutionExitRefusal>;
  /** A requested, failed or stale running exit becomes running. */
  start(
    token: string,
    exitId: string,
  ): Promise<Ok<{ exit: InstitutionExitRow }> | InstitutionExitRefusal>;
  /**
   * A running exit becomes ready with the manifest's hash, or failed with a
   * code, only for the run that started at `startedAt` (its ISO instant).
   */
  finish(
    token: string,
    exitId: string,
    startedAt: string,
    outcome: { manifestSha256: string } | { failureCode: InstitutionExitFailure },
  ): Promise<Ok<{ exit: InstitutionExitRow }> | InstitutionExitRefusal>;
  /** The closed list of sources with their data class. */
  sources(
    token: string,
  ): Promise<Ok<{ sources: InstitutionExitSource[] }> | InstitutionExitRefusal>;
  /** One page of one source of the running exit's institution, after `after` (null: the first). */
  rows(
    token: string,
    exitId: string,
    source: string,
    after: readonly unknown[] | null,
    limit: number,
  ): Promise<Ok<{ rows: InstitutionExitDataRow[] }> | InstitutionExitRefusal>;
};

const REFUSALS = new Map<unknown, InstitutionExitRefusal["status"]>([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid"],
]);

function refusal(error: unknown): InstitutionExitRefusal {
  let code: unknown;
  try {
    code = error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    code = undefined;
  }
  return { status: REFUSALS.get(code) ?? "unavailable" };
}

const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

function instant(value: unknown): string | undefined {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : undefined;
}

const nullableInstant = (value: unknown): string | null | undefined =>
  value === null ? null : instant(value);

function exitOf(row: Record<string, unknown>): InstitutionExitRow | undefined {
  const requestedAt = instant(row.requestedAt);
  const startedAt = nullableInstant(row.startedAt);
  const finishedAt = nullableInstant(row.finishedAt);
  const sha = row.manifestSha256;
  const failure = row.failureCode;
  if (
    !isUuid(row.exitId) ||
    !isUuid(row.institutionId) ||
    typeof row.writtenRequestRef !== "string" ||
    typeof row.recipientLabel !== "string" ||
    typeof row.state !== "string" ||
    !(STATES as readonly string[]).includes(row.state) ||
    !isUuid(row.requestedBy) ||
    requestedAt === undefined ||
    startedAt === undefined ||
    finishedAt === undefined ||
    !(sha === null || (typeof sha === "string" && SHA256.test(sha))) ||
    !(
      failure === null ||
      (typeof failure === "string" && (FAILURES as readonly string[]).includes(failure))
    )
  ) {
    return undefined;
  }
  return {
    exitId: row.exitId,
    institutionId: row.institutionId,
    writtenRequestRef: row.writtenRequestRef,
    recipientLabel: row.recipientLabel,
    state: row.state as InstitutionExitState,
    requestedBy: row.requestedBy,
    requestedAt,
    startedAt,
    finishedAt,
    manifestSha256: sha,
    failureCode: failure as InstitutionExitFailure | null,
  };
}

const EXIT_COLUMNS = `id AS "exitId", institution_id AS "institutionId",
       written_request_ref AS "writtenRequestRef", recipient_label AS "recipientLabel", state,
       requested_by AS "requestedBy", requested_at AS "requestedAt", started_at AS "startedAt",
       finished_at AS "finishedAt", manifest_sha256 AS "manifestSha256", failure_code AS "failureCode"`;
const REQUEST_SQL = `SELECT ${EXIT_COLUMNS} FROM app.operator_institution_exit_request($1, $2, $3)`;
const LIST_SQL = `SELECT ${EXIT_COLUMNS} FROM app.operator_institution_exits($1)`;
const START_SQL = `SELECT ${EXIT_COLUMNS} FROM app.operator_institution_exit_start($1)`;
const FINISH_SQL = `SELECT ${EXIT_COLUMNS} FROM app.operator_institution_exit_finish($1, $2, $3, $4)`;
const SOURCES_SQL =
  'SELECT source, data_class AS "dataClass" FROM app.institution_exit_sources() ORDER BY source';
// Both as text: the key goes back as the next page's $3, the row leaves as
// the database wrote it, never parsed and written again here.
const ROWS_SQL = `SELECT row_key::text AS "key", row_data::text AS "json"
  FROM app.operator_institution_exit_rows($1, $2, $3::jsonb, $4)`;

type Rows = readonly Record<string, unknown>[];

const isRefusal = (value: Rows | InstitutionExitRefusal): value is InstitutionExitRefusal =>
  !Array.isArray(value);

export function createInstitutionExitStore(withActor: WithActor): InstitutionExitStore {
  async function query(
    token: string,
    sql: string,
    values: readonly unknown[],
  ): Promise<Rows | InstitutionExitRefusal> {
    try {
      const { rows } = await withActor(token, (tx) =>
        tx.query<Record<string, unknown>>(sql, [...values]),
      );
      return rows;
    } catch (error) {
      return refusal(error);
    }
  }

  async function one(
    token: string,
    sql: string,
    values: readonly unknown[],
  ): Promise<Ok<{ exit: InstitutionExitRow }> | InstitutionExitRefusal> {
    const rows = await query(token, sql, values);
    if (isRefusal(rows)) return rows;
    if (rows.length !== 1) return { status: "unavailable" };
    const exit = exitOf(rows[0]!);
    return exit === undefined ? { status: "unavailable" } : { status: "ok", exit };
  }

  return {
    async request(token, input) {
      if (!isUuid(input.institutionId)) return { status: "invalid" };
      return one(token, REQUEST_SQL, [
        input.institutionId,
        input.writtenRequestRef,
        input.recipientLabel,
      ]);
    },

    async list(token, limit) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) return { status: "invalid" };
      const rows = await query(token, LIST_SQL, [limit + 1]);
      if (isRefusal(rows)) return rows;
      const exits: InstitutionExitRow[] = [];
      for (const row of rows.slice(0, limit)) {
        const exit = exitOf(row);
        if (exit === undefined) return { status: "unavailable" };
        exits.push(exit);
      }
      return { status: "ok", exits, truncated: rows.length > limit };
    },

    async start(token, exitId) {
      if (!isUuid(exitId)) return { status: "invalid" };
      const result = await one(token, START_SQL, [exitId]);
      if (
        result.status === "ok" &&
        (result.exit.exitId !== exitId || result.exit.state !== "running")
      ) {
        return { status: "unavailable" };
      }
      return result;
    },

    async finish(token, exitId, startedAt, outcome) {
      if (!isUuid(exitId) || instant(new Date(startedAt)) !== startedAt) {
        return { status: "invalid" };
      }
      const sha = "manifestSha256" in outcome ? outcome.manifestSha256 : null;
      const failure = "failureCode" in outcome ? outcome.failureCode : null;
      const result = await one(token, FINISH_SQL, [exitId, startedAt, sha, failure]);
      if (
        result.status === "ok" &&
        (result.exit.exitId !== exitId ||
          result.exit.startedAt !== startedAt ||
          result.exit.state !== (sha === null ? "failed" : "ready") ||
          result.exit.manifestSha256 !== sha ||
          result.exit.failureCode !== failure)
      ) {
        return { status: "unavailable" };
      }
      return result;
    },

    async sources(token) {
      const rows = await query(token, SOURCES_SQL, []);
      if (isRefusal(rows)) return rows;
      const sources: InstitutionExitSource[] = [];
      for (const row of rows) {
        const { source, dataClass } = row;
        if (
          typeof source !== "string" ||
          !SOURCE.test(source) ||
          typeof dataClass !== "number" ||
          !Number.isInteger(dataClass) ||
          dataClass < 1 ||
          dataClass > 30
        ) {
          return { status: "unavailable" };
        }
        sources.push({ source, dataClass });
      }
      return { status: "ok", sources };
    },

    async rows(token, exitId, source, after, limit) {
      if (
        !isUuid(exitId) ||
        !SOURCE.test(source) ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > INSTITUTION_EXIT_PAGE_ROWS
      ) {
        return { status: "invalid" };
      }
      const rows = await query(token, ROWS_SQL, [
        exitId,
        source,
        after === null ? null : JSON.stringify(after),
        limit,
      ]);
      if (isRefusal(rows)) return rows;
      if (rows.length > limit) return { status: "unavailable" };
      const out: InstitutionExitDataRow[] = [];
      for (const row of rows) {
        if (typeof row.key !== "string" || typeof row.json !== "string") {
          return { status: "unavailable" };
        }
        let key: unknown;
        try {
          key = JSON.parse(row.key);
        } catch {
          return { status: "unavailable" };
        }
        if (!Array.isArray(key) || key.length === 0 || !row.json.startsWith("{")) {
          return { status: "unavailable" };
        }
        out.push({ key, json: row.json });
      }
      return { status: "ok", rows: out };
    },
  };
}
