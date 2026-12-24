// NF-O-DNEVNIK-SRV (Ductus#2071): the log of the operator's actions across
// every institution (migration 20261223180000_operator_action_log.sql) and,
// from 20261227360000_operator_action_sources.sql, the actions that leave a
// row of their own (onboarding, infrastructure permission, app state). Who may
// record and read it (the platform operator, from its session) and which rows
// an administrator reads (those of its own institution, from its
// session) is the database's; this adapter only checks input before the call
// and maps rows and refusals. ZD401, ZD403, ZD404 and ZD422 become refusals;
// anything else, or a row outside its shape, is "unavailable".
import type { WithActor } from "../index.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The actions the two reads ask the database for. It also knows
 * institution_branding, infrastructure_permission and app_state: they are not
 * asked for until the web accepts them, since it refuses a page with an action
 * it does not know. Adding them here and in the contract publishes them.
 */
export const OPERATOR_ACTION_KINDS = [
  "institution_onboarding",
  "first_admin",
  "institution_key",
  "alarm",
  "sign_in",
  "support_access",
  "institution_exit",
] as const;
/** ARH-S9d: every kind the log holds, for the second reads; record writes only the first list. */
export const OPERATOR_ACTION_KINDS_SECOND = [
  ...OPERATOR_ACTION_KINDS,
  "institution_branding",
  "infrastructure_permission",
  "app_state",
] as const;
export type OperatorActionKind = (typeof OPERATOR_ACTION_KINDS)[number];

export const OPERATOR_ACTION_RESULTS = ["succeeded", "refused", "failed"] as const;
export type OperatorActionResult = (typeof OPERATOR_ACTION_RESULTS)[number];

/** The most rows one read asks for; the database takes one more to tell more exist. */
export const OPERATOR_ACTION_LOG_LIMIT = 1000;

export type OperatorActionSecondKind = (typeof OPERATOR_ACTION_KINDS_SECOND)[number];

export type OperatorActionRow<K extends string = OperatorActionKind> = {
  readonly entryId: string;
  readonly operatorId: string;
  readonly action: K;
  readonly outcome: OperatorActionResult;
  readonly at: string;
  /** null: the action concerned no institution. */
  readonly institutionId: string | null;
};

export type OperatorActionLogRefusal = {
  readonly status: "unauthenticated" | "forbidden" | "not_found" | "invalid" | "unavailable";
};

export type OperatorActionLogPage<K extends string = OperatorActionKind> = {
  readonly status: "ok";
  readonly entries: OperatorActionRow<K>[];
  readonly truncated: boolean;
};

export type OperatorActionRecorded = {
  readonly status: "ok";
  readonly entryId: string;
  readonly operatorId: string;
  readonly at: string;
};

export type OperatorActionInput = {
  readonly action: string;
  /** null: the action concerned no institution. */
  readonly institutionId: string | null;
  readonly outcome: string;
};

export type OperatorActionLog = {
  /**
   * The operator records one of its own actions, as the account of the
   * session; for the server's operator routes, never a client's body.
   */
  record(
    token: string,
    input: OperatorActionInput,
  ): Promise<OperatorActionRecorded | OperatorActionLogRefusal>;
  /** The operator reads the log: every row (null) or one institution's, newest first. */
  read(
    token: string,
    institutionId: string | null,
    limit: number,
  ): Promise<OperatorActionLogPage | OperatorActionLogRefusal>;
  /** A confirmed administrator reads its own institution's rows, newest first. */
  readInstitution(
    token: string,
    limit: number,
  ): Promise<OperatorActionLogPage | OperatorActionLogRefusal>;
  /** read over every kind the log holds. */
  readSecond(
    token: string,
    institutionId: string | null,
    limit: number,
  ): Promise<OperatorActionLogPage<OperatorActionSecondKind> | OperatorActionLogRefusal>;
  /** readInstitution over every kind the log holds. */
  readInstitutionSecond(
    token: string,
    limit: number,
  ): Promise<OperatorActionLogPage<OperatorActionSecondKind> | OperatorActionLogRefusal>;
};

const REFUSALS = new Map<unknown, OperatorActionLogRefusal["status"]>([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
  ["ZD422", "invalid"],
]);

function refusal(error: unknown): OperatorActionLogRefusal {
  let code: unknown;
  try {
    code = error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    code = undefined;
  }
  return { status: REFUSALS.get(code) ?? "unavailable" };
}

const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isAction = <K extends string>(kinds: readonly K[], value: unknown): value is K =>
  typeof value === "string" && (kinds as readonly string[]).includes(value);
const isResult = (value: unknown): value is OperatorActionResult =>
  typeof value === "string" && (OPERATOR_ACTION_RESULTS as readonly string[]).includes(value);

function instant(value: unknown): string | undefined {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : undefined;
}

function rowOf<K extends string>(
  row: Record<string, unknown>,
  kinds: readonly K[],
): OperatorActionRow<K> | undefined {
  const at = instant(row.at);
  if (
    !isUuid(row.entryId) ||
    !isUuid(row.operatorId) ||
    !isAction(kinds, row.action) ||
    !isResult(row.outcome) ||
    at === undefined ||
    !(row.institutionId === null || isUuid(row.institutionId))
  ) {
    return undefined;
  }
  return {
    entryId: row.entryId,
    operatorId: row.operatorId,
    action: row.action,
    outcome: row.outcome,
    at,
    institutionId: row.institutionId,
  };
}

const COLUMNS = `entry_id AS "entryId", operator_id AS "operatorId", action, outcome,
       occurred_at AS at, institution_id AS "institutionId"`;
const RECORD_SQL = `SELECT entry_id AS "entryId", operator_id AS "operatorId", occurred_at AS at
  FROM app.operator_action_record($1, $2, $3)`;
const READ_SQL = `SELECT ${COLUMNS} FROM app.operator_action_log($1, $2, $3)`;
const INSTITUTION_SQL = `SELECT ${COLUMNS} FROM app.institution_operator_action_log($1, $2)`;

type Rows = readonly Record<string, unknown>[];

const isRefusal = (value: Rows | OperatorActionLogRefusal): value is OperatorActionLogRefusal =>
  !Array.isArray(value);

const validLimit = (limit: number): boolean =>
  Number.isInteger(limit) && limit >= 1 && limit <= OPERATOR_ACTION_LOG_LIMIT;

function pageOf<K extends string>(
  rows: Rows,
  kinds: readonly K[],
  limit: number,
  belongs: (row: OperatorActionRow<K>) => boolean,
): OperatorActionLogPage<K> | OperatorActionLogRefusal {
  const entries: OperatorActionRow<K>[] = [];
  for (const raw of rows.slice(0, limit)) {
    const row = rowOf(raw, kinds);
    // A row outside its shape, or one the caller may not see, is a fault.
    if (row === undefined || !belongs(row)) return { status: "unavailable" };
    entries.push(row);
  }
  return { status: "ok", entries, truncated: rows.length > limit };
}

export function createOperatorActionLog(withActor: WithActor): OperatorActionLog {
  async function query(
    token: string,
    sql: string,
    values: readonly unknown[],
  ): Promise<Rows | OperatorActionLogRefusal> {
    try {
      const { rows } = await withActor(token, (tx) =>
        tx.query<Record<string, unknown>>(sql, [...values]),
      );
      return rows;
    } catch (error) {
      return refusal(error);
    }
  }

  async function readAll<K extends string>(
    token: string,
    institutionId: string | null,
    limit: number,
    kinds: readonly K[],
  ): Promise<OperatorActionLogPage<K> | OperatorActionLogRefusal> {
    if (!validLimit(limit) || !(institutionId === null || isUuid(institutionId))) {
      return { status: "invalid" };
    }
    const rows = await query(token, READ_SQL, [institutionId, limit + 1, [...kinds]]);
    if (isRefusal(rows)) return rows;
    return pageOf(
      rows,
      kinds,
      limit,
      (row) => institutionId === null || row.institutionId === institutionId,
    );
  }

  async function readOwn<K extends string>(
    token: string,
    limit: number,
    kinds: readonly K[],
  ): Promise<OperatorActionLogPage<K> | OperatorActionLogRefusal> {
    if (!validLimit(limit)) return { status: "invalid" };
    const rows = await query(token, INSTITUTION_SQL, [limit + 1, [...kinds]]);
    if (isRefusal(rows)) return rows;
    // The database gives only the caller's own institution: one, never none.
    let own: string | null = null;
    return pageOf(rows, kinds, limit, (row) => {
      own ??= row.institutionId;
      return row.institutionId !== null && row.institutionId === own;
    });
  }

  return {
    async record(token, input) {
      if (
        !isAction(OPERATOR_ACTION_KINDS, input.action) ||
        !isResult(input.outcome) ||
        !(input.institutionId === null || isUuid(input.institutionId))
      ) {
        return { status: "invalid" };
      }
      const rows = await query(token, RECORD_SQL, [
        input.action,
        input.institutionId,
        input.outcome,
      ]);
      if (isRefusal(rows)) return rows;
      if (rows.length !== 1) return { status: "unavailable" };
      const row = rows[0]!;
      const at = instant(row.at);
      if (!isUuid(row.entryId) || !isUuid(row.operatorId) || at === undefined) {
        return { status: "unavailable" };
      }
      return { status: "ok", entryId: row.entryId, operatorId: row.operatorId, at };
    },

    read: (token, institutionId, limit) =>
      readAll(token, institutionId, limit, OPERATOR_ACTION_KINDS),
    readInstitution: (token, limit) => readOwn(token, limit, OPERATOR_ACTION_KINDS),
    readSecond: (token, institutionId, limit) =>
      readAll(token, institutionId, limit, OPERATOR_ACTION_KINDS_SECOND),
    readInstitutionSecond: (token, limit) => readOwn(token, limit, OPERATOR_ACTION_KINDS_SECOND),
  };
}
