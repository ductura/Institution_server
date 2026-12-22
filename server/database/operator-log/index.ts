import { isIP } from "node:net";

// One call of the definer function of the logs database
// (db/logs/migrations/20261116190000_operator_log.sql, DAN-835-1). Only
// ductus_logs_reader may execute it, so the query runs on the reader pool
// (registry.ts: logsReader), never on the writer's. The function already
// masks every address and leaves out every field it cannot vouch for; the
// reader checks the rows again and refuses the whole answer on any doubt.
const SQL = `SELECT seq::text AS seq,
       at,
       kind,
       request_id AS "requestId",
       account_kind AS "accountKind",
       fields
  FROM public.operator_log($1::timestamptz, $2::timestamptz, $3::bigint)`;

/** operator_log's LIMIT: the most rows one call returns. */
export const OPERATOR_LOG_PAGE = 1000;

/** What the reader uses of a pool: one parameterised statement. */
export type OperatorLogQuery = (
  text: string,
  values: readonly unknown[],
) => Promise<{ readonly rows: readonly unknown[] }>;

export type OperatorLogWindow = {
  /** Inclusive. */
  readonly from: Date;
  /** Exclusive. */
  readonly to: Date;
  /** The seq the page starts after; 0 for the first page. */
  readonly after: number;
};

export type OperatorLogRow = {
  readonly seq: number;
  readonly at: Date;
  readonly kind: unknown;
  readonly requestId: unknown;
  readonly accountKind: unknown;
  readonly fields: Readonly<Record<string, unknown>>;
};

export type OperatorLogReader = (window: OperatorLogWindow) => Promise<OperatorLogRow[]>;

const DIGITS = /^[1-9][0-9]*$/u;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;

// A whole address in a value: the function masks to a network ("/24",
// "/48"), so a value that parses as a bare host is a mask that failed.
const holdsFullAddress = (fields: Record<string, unknown>): boolean =>
  Object.values(fields).some((value) => typeof value === "string" && isIP(value) !== 0);

function invalid(): never {
  throw new Error("operator log: invalid row");
}

/**
 * The reader over `query`. Kind, request id, account kind and the field names
 * and values are checked by the route against the contract; here are the
 * checks the contract cannot make: the order of seq, the window, the page and
 * that no address comes out whole.
 */
export function createOperatorLogReader(query: OperatorLogQuery): OperatorLogReader {
  return async ({ from, to, after }) => {
    const { rows } = await query(SQL, [from.toISOString(), to.toISOString(), String(after)]);
    if (rows.length > OPERATOR_LOG_PAGE) throw new Error("operator log: page too long");
    let previous = after;
    return rows.map((row): OperatorLogRow => {
      if (!isPlainObject(row)) invalid();
      const { seq: text, at, kind, requestId, accountKind, fields } = row;
      if (typeof text !== "string" || !DIGITS.test(text)) invalid();
      const seq = Number(text);
      if (!Number.isSafeInteger(seq) || seq <= previous) invalid();
      previous = seq;
      if (!(at instanceof Date) || Number.isNaN(at.getTime())) invalid();
      if (at.getTime() < from.getTime() || at.getTime() >= to.getTime()) invalid();
      if (!isPlainObject(fields) || holdsFullAddress(fields)) invalid();
      return { seq, at, kind, requestId, accountKind, fields };
    });
  };
}

// NF-O-DNEVNIK-SRV: the log of the operator's actions in the main database
// (audit.operator_action_log), beside the read of the logs database above.
export {
  createOperatorActionLog,
  OPERATOR_ACTION_KINDS,
  OPERATOR_ACTION_KINDS_SECOND,
  OPERATOR_ACTION_LOG_LIMIT,
  OPERATOR_ACTION_RESULTS,
  type OperatorActionLog,
  type OperatorActionLogRefusal,
  type OperatorActionRow,
} from "./operator-actions.ts";
