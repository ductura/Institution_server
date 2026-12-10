// SRV-STANJE-APP: the application switch (migration
// 20261221880000_app_state.sql). read() is anyone's, no session needed
// (app.app_state); switch() and changes() are an operator's (an account in
// identity.platform_operator, ZD403 otherwise; ZD401 without a session), and
// the server also keeps those routes behind step 8. A switch to the same
// state and message is ZD409 and logs nothing. A row outside the expected
// shape makes the whole answer "unavailable".
import type { WithActor } from "../index.ts";

export const APP_STATE_VALUES = ["running", "stopped"] as const;
export type AppStateValue = (typeof APP_STATE_VALUES)[number];

/** The state as anyone reads it. */
export type AppStateRead = {
  readonly state: AppStateValue;
  readonly message: string | null;
  readonly changedAt: Date | null;
};

/** One row of the log of the switch. */
export type AppStateLogRow = {
  readonly changeId: number;
  readonly state: AppStateValue;
  readonly message: string | null;
  readonly reason: string;
  readonly changedAt: Date;
  readonly actorId: string;
  readonly actorInstitutionId: string;
};

type Refusal = "unauthenticated" | "forbidden" | "invalid_input" | "conflict" | "unavailable";

export type AppStateSwitchResult =
  { readonly status: "ok"; readonly change: AppStateLogRow } | { readonly status: Refusal };

export type AppStateLogResult =
  | {
      readonly status: "ok";
      readonly current: AppStateRead;
      readonly changes: readonly AppStateLogRow[];
    }
  | { readonly status: Exclude<Refusal, "invalid_input" | "conflict"> };

export type AppStateStore = {
  /** The state for anyone; throws when the database does not answer or the row is malformed. */
  read(): Promise<AppStateRead>;
  /** The operator's switch: one appended row of the log, or a refusal. */
  switch(
    token: string,
    state: AppStateValue,
    reason: string,
    message: string | null,
  ): Promise<AppStateSwitchResult>;
  /** The operator's read: the state now and the newest changes. */
  changes(token: string): Promise<AppStateLogResult>;
};

/** The most rows one read of the log gives; the database's LIMIT. */
export const APP_STATE_LOG_LIMIT = 50;

const READ_SQL = `SELECT state, message, changed_at AS "changedAt" FROM app.app_state()`;
const LOG_COLUMNS = `change_id AS "changeId", state, message, reason, changed_at AS "changedAt",
       changed_by AS "actorId", changed_by_institution AS "actorInstitutionId"`;
const SWITCH_SQL = `SELECT ${LOG_COLUMNS} FROM app.set_app_state($1::text, $2::text, $3::text)`;
const LOG_SQL = `SELECT ${LOG_COLUMNS} FROM app.app_state_changes()`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

type Row = Record<string, unknown>;

const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isDate = (value: unknown): value is Date =>
  value instanceof Date && !Number.isNaN(value.getTime());
const isState = (value: unknown): value is AppStateValue =>
  typeof value === "string" && (APP_STATE_VALUES as readonly string[]).includes(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/** A bigint id as PostgreSQL sends it (a string of digits) or as a number, when it is a safe integer. */
function idOf(value: unknown): number | undefined {
  const id =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^[1-9][0-9]{0,15}$/u.test(value)
        ? Number(value)
        : NaN;
  return Number.isSafeInteger(id) && id >= 1 ? id : undefined;
}

function stateOf(row: Row | undefined): AppStateRead | undefined {
  if (row === undefined) return undefined;
  const { state, message, changedAt } = row;
  if (!isState(state) || !(message === null || isText(message))) return undefined;
  if (!(changedAt === null || isDate(changedAt))) return undefined;
  // Before the first switch there is neither a time nor a message, and the application runs.
  if (changedAt === null && (state !== "running" || message !== null)) return undefined;
  return { state, message, changedAt };
}

function logRowOf(row: Row): AppStateLogRow | undefined {
  const { state, message, reason, changedAt, actorId, actorInstitutionId } = row;
  const changeId = idOf(row.changeId);
  if (
    changeId === undefined ||
    !isState(state) ||
    !(message === null || isText(message)) ||
    !isText(reason) ||
    !isDate(changedAt) ||
    !isUuid(actorId) ||
    !isUuid(actorInstitutionId)
  ) {
    return undefined;
  }
  return { changeId, state, message, reason, changedAt, actorId, actorInstitutionId };
}

function codeOf(error: unknown): unknown {
  try {
    return error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

function refusalOf(error: unknown): Refusal {
  const code = codeOf(error);
  if (code === "ZD401") return "unauthenticated";
  if (code === "ZD403") return "forbidden";
  if (code === "ZD422") return "invalid_input";
  if (code === "ZD409") return "conflict";
  return "unavailable";
}

export function createAppStateStore(withActor: WithActor): AppStateStore {
  return {
    async read() {
      // No session: the state is public, and an anonymous withActor sends no token.
      const rows = await withActor(null, async (tx) => (await tx.query<Row>(READ_SQL)).rows);
      const read = rows.length === 1 ? stateOf(rows[0]) : undefined;
      if (read === undefined) throw new Error("app state outside the expected shape");
      return read;
    },

    async switch(token, state, reason, message) {
      let rows: readonly Row[];
      try {
        rows = await withActor(
          token,
          async (tx) => (await tx.query<Row>(SWITCH_SQL, [state, reason, message])).rows,
        );
      } catch (error) {
        return { status: refusalOf(error) };
      }
      const change = rows.length === 1 && rows[0] !== undefined ? logRowOf(rows[0]) : undefined;
      // The row must be the switch that was asked for.
      if (
        change === undefined ||
        change.state !== state ||
        change.reason !== reason ||
        change.message !== message
      ) {
        return { status: "unavailable" };
      }
      return { status: "ok", change };
    },

    async changes(token) {
      let read: { log: readonly Row[]; now: readonly Row[] };
      try {
        read = await withActor(token, async (tx) => {
          // The log first: it raises ZD401/ZD403 before the state is read.
          const log = (await tx.query<Row>(LOG_SQL)).rows;
          const now = (await tx.query<Row>(READ_SQL)).rows;
          return { log, now };
        });
      } catch (error) {
        const refusal = refusalOf(error);
        return {
          status: refusal === "invalid_input" || refusal === "conflict" ? "unavailable" : refusal,
        };
      }
      const current = read.now.length === 1 ? stateOf(read.now[0]) : undefined;
      if (current === undefined || read.log.length > APP_STATE_LOG_LIMIT)
        return { status: "unavailable" };
      const changes: AppStateLogRow[] = [];
      for (const row of read.log) {
        const change = logRowOf(row);
        if (change === undefined) return { status: "unavailable" };
        changes.push(change);
      }
      return { status: "ok", current, changes };
    },
  };
}
