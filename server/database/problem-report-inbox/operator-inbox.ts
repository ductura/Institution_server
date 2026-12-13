// NF-O-PRIJAVE-SRV (Ductus#2071): the operator's inbox of problem reports
// across every institution, the institution's escalation and the reporter's
// own reports (migration 20261223500000_operator_problem_report_inbox.sql).
// Who reads or changes what is the database's: the operator is the session's
// (identity.infrastructure_operator()), the administrator and the reporter
// are the session's, never an input. The operator's rows carry the reference
// and the closed technical context, never the reporter's description or who
// sent it. This adapter only checks input before the call and maps rows and
// refusals: ZD401, ZD403, ZD404 and ZD422 become refusals; anything else, or
// a row outside its class, is "unavailable".
import type { WithActor } from "../index.ts";

const CATEGORIES = ["technical", "account", "course"] as const;
const STATUSES = ["received", "resolved"] as const;
const FAMILIES = ["chromium", "firefox", "safari", "other"] as const;
const SYNC_STATES = [
  ...["EDITING", "SAVING_LOCAL", "LOCAL_DURABLE", "SYNCING", "SYNCED", "CONFLICT", "ERROR"],
  "RECOVERY_REQUIRED",
] as const;
/** The operator's state of a report (the check of identity.operator_problem_report). */
export const OPERATOR_REPORT_STATES = ["open", "in_progress", "resolved"] as const;
const API_VERSION = /^(?:0|[1-9][0-9]{0,3})\.(?:0|[1-9][0-9]{0,3})\.(?:0|[1-9][0-9]{0,3})$/;
const APP_VERSION =
  /^(?:(?:0|[1-9][0-9]{0,3})\.(?:0|[1-9][0-9]{0,3})\.(?:0|[1-9][0-9]{0,3})(?:\+[0-9a-f]{7,40})?|[0-9a-f]{7,40})$/;
const REFERENCE = /^PR-[0-9A-F]{10}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type OperatorReportState = (typeof OPERATOR_REPORT_STATES)[number];

export type OperatorProblemReportRow = {
  readonly reference: string;
  readonly institutionId: string;
  readonly category: (typeof CATEGORIES)[number];
  readonly escalatedAt: string | null;
  readonly route: string | null;
  readonly appVersion: string;
  readonly browser: { readonly family: (typeof FAMILIES)[number]; readonly major: number | null };
  readonly syncState: (typeof SYNC_STATES)[number] | null;
  readonly apiVersion: string | null;
  readonly createdAt: string;
  readonly state: OperatorReportState;
  readonly assigneeId: string | null;
  readonly stateChangedAt: string | null;
};

export type OperatorReportUpdate = {
  readonly status: "ok";
  readonly reference: string;
  readonly institutionId: string;
  readonly state: OperatorReportState;
  readonly assigneeId: string | null;
  readonly stateChangedAt: string | null;
  readonly changed: boolean;
};

export type ProblemReportEscalation = {
  readonly status: "ok";
  readonly reference: string;
  readonly escalatedAt: string;
  readonly changed: boolean;
};

export type OwnProblemReportRow = {
  readonly reference: string;
  readonly category: (typeof CATEGORIES)[number];
  readonly createdAt: string;
  readonly status: (typeof STATUSES)[number];
  readonly statusChangedAt: string | null;
  readonly escalated: boolean;
  readonly operatorState: OperatorReportState | null;
  readonly operatorStateChangedAt: string | null;
};

export type OperatorInboxRefusal = {
  readonly status: "unauthenticated" | "forbidden" | "not_found" | "invalid" | "unavailable";
};

export type OperatorProblemReportInbox = {
  /** The operator's inbox: at most `limit`, `truncated` when more exist. */
  list(
    token: string,
    limit: number,
  ): Promise<
    { status: "ok"; reports: OperatorProblemReportRow[]; truncated: boolean } | OperatorInboxRefusal
  >;
  /** The operator sets the state and the assignment of a report of the inbox. */
  update(
    token: string,
    reference: string,
    state: string,
    assigneeId: string | null,
  ): Promise<OperatorReportUpdate | OperatorInboxRefusal>;
  /** A confirmed administrator passes a report of its institution on to the operator. */
  escalate(
    token: string,
    reference: string,
  ): Promise<ProblemReportEscalation | OperatorInboxRefusal>;
  /** The caller's own reports with both states: at most `limit`. */
  mine(
    token: string,
    limit: number,
  ): Promise<
    { status: "ok"; reports: OwnProblemReportRow[]; truncated: boolean } | OperatorInboxRefusal
  >;
};

/** The most rows one call asks for; the database takes one more to tell more exist. */
export const OPERATOR_INBOX_LIMIT = 1000;

const REFUSALS = new Map<unknown, OperatorInboxRefusal["status"]>([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
  ["ZD422", "invalid"],
]);

function refusal(error: unknown): OperatorInboxRefusal {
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
const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isReference = (value: unknown): value is string =>
  typeof value === "string" && REFERENCE.test(value);

function instant(value: unknown): string | undefined {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : undefined;
}

/** An instant, null for null, undefined for anything else. */
function instantOrNull(value: unknown): string | null | undefined {
  return value === null ? null : instant(value);
}

function operatorRowOf(row: Record<string, unknown>): OperatorProblemReportRow | undefined {
  const createdAt = instant(row.createdAt);
  const escalatedAt = instantOrNull(row.escalatedAt);
  const stateChangedAt = instantOrNull(row.stateChangedAt);
  const major = row.browserMajor;
  if (
    !isReference(row.reference) ||
    !isUuid(row.institutionId) ||
    !member(CATEGORIES, row.category) ||
    escalatedAt === undefined ||
    // Only a technical report is in the inbox without an escalation.
    (escalatedAt === null && row.category !== "technical") ||
    !(row.route === null || (typeof row.route === "string" && row.route.length <= 128)) ||
    typeof row.appVersion !== "string" ||
    !APP_VERSION.test(row.appVersion) ||
    !member(FAMILIES, row.browserFamily) ||
    !(
      major === null ||
      (Number.isInteger(major) && (major as number) >= 0 && (major as number) <= 999)
    ) ||
    !(row.syncState === null || member(SYNC_STATES, row.syncState)) ||
    !(
      row.apiVersion === null ||
      (typeof row.apiVersion === "string" && API_VERSION.test(row.apiVersion))
    ) ||
    createdAt === undefined ||
    !member(OPERATOR_REPORT_STATES, row.state) ||
    !(row.assigneeId === null || isUuid(row.assigneeId)) ||
    stateChangedAt === undefined
  ) {
    return undefined;
  }
  return {
    reference: row.reference,
    institutionId: row.institutionId,
    category: row.category,
    escalatedAt,
    route: row.route,
    appVersion: row.appVersion,
    browser: { family: row.browserFamily, major: major as number | null },
    syncState: row.syncState,
    apiVersion: row.apiVersion,
    createdAt,
    state: row.state,
    assigneeId: row.assigneeId,
    stateChangedAt,
  };
}

function ownRowOf(row: Record<string, unknown>): OwnProblemReportRow | undefined {
  const createdAt = instant(row.createdAt);
  const statusChangedAt = instantOrNull(row.statusChangedAt);
  const operatorStateChangedAt = instantOrNull(row.operatorStateChangedAt);
  if (
    !isReference(row.reference) ||
    !member(CATEGORIES, row.category) ||
    createdAt === undefined ||
    !member(STATUSES, row.status) ||
    statusChangedAt === undefined ||
    typeof row.escalated !== "boolean" ||
    !(row.operatorState === null || member(OPERATOR_REPORT_STATES, row.operatorState)) ||
    operatorStateChangedAt === undefined ||
    // Outside the operator's inbox there is no operator's state nor its time.
    (row.operatorState === null && operatorStateChangedAt !== null) ||
    // An escalated report is always in the operator's inbox.
    (row.escalated && row.operatorState === null)
  ) {
    return undefined;
  }
  return {
    reference: row.reference,
    category: row.category,
    createdAt,
    status: row.status,
    statusChangedAt,
    escalated: row.escalated,
    operatorState: row.operatorState,
    operatorStateChangedAt,
  };
}

const LIST_SQL = `SELECT reference, institution_id AS "institutionId", category, escalated_at AS "escalatedAt",
       route, app_version AS "appVersion", browser_family AS "browserFamily", browser_major AS "browserMajor",
       sync_state AS "syncState", api_version AS "apiVersion", created_at AS "createdAt", state,
       assignee_id AS "assigneeId", state_changed_at AS "stateChangedAt"
  FROM app.operator_problem_reports($1)`;
const UPDATE_SQL = `SELECT reference, institution_id AS "institutionId", state, assignee_id AS "assigneeId",
       state_changed_at AS "stateChangedAt", changed
  FROM app.operator_problem_report_update($1, $2, $3)`;
const ESCALATE_SQL = `SELECT reference, escalated_at AS "escalatedAt", changed
  FROM app.escalate_problem_report($1)`;
const MINE_SQL = `SELECT reference, category, created_at AS "createdAt", status,
       status_changed_at AS "statusChangedAt", escalated, operator_state AS "operatorState",
       operator_state_changed_at AS "operatorStateChangedAt"
  FROM app.my_problem_reports($1)`;

/** At most `limit` rows mapped by `of`; any row outside its class makes the whole read unavailable. */
async function readPage<T>(
  withActor: WithActor,
  token: string,
  sql: string,
  limit: number,
  of: (row: Record<string, unknown>) => T | undefined,
): Promise<{ status: "ok"; rows: T[]; truncated: boolean } | OperatorInboxRefusal> {
  if (!Number.isInteger(limit) || limit < 1 || limit > OPERATOR_INBOX_LIMIT) {
    return { status: "invalid" };
  }
  let rows: readonly Record<string, unknown>[];
  try {
    ({ rows } = await withActor(token, (tx) =>
      tx.query<Record<string, unknown>>(sql, [limit + 1]),
    ));
  } catch (error) {
    return refusal(error);
  }
  const mapped: T[] = [];
  for (const row of rows.slice(0, limit)) {
    const value = of(row);
    if (value === undefined) return { status: "unavailable" };
    mapped.push(value);
  }
  return { status: "ok", rows: mapped, truncated: rows.length > limit };
}

export function createOperatorProblemReportInbox(withActor: WithActor): OperatorProblemReportInbox {
  return {
    async list(token, limit) {
      const page = await readPage(withActor, token, LIST_SQL, limit, operatorRowOf);
      return page.status === "ok"
        ? { status: "ok", reports: page.rows, truncated: page.truncated }
        : page;
    },

    async update(token, reference, state, assigneeId) {
      if (
        !isReference(reference) ||
        !member(OPERATOR_REPORT_STATES, state) ||
        !(assigneeId === null || isUuid(assigneeId))
      ) {
        return { status: "invalid" };
      }
      let rows: readonly Record<string, unknown>[];
      try {
        ({ rows } = await withActor(token, (tx) =>
          tx.query<Record<string, unknown>>(UPDATE_SQL, [reference, state, assigneeId]),
        ));
      } catch (error) {
        return refusal(error);
      }
      if (rows.length !== 1) return { status: "unavailable" };
      const row = rows[0]!;
      const stateChangedAt = instantOrNull(row.stateChangedAt);
      if (
        row.reference !== reference ||
        !isUuid(row.institutionId) ||
        row.state !== state ||
        row.assigneeId !== assigneeId ||
        stateChangedAt === undefined ||
        typeof row.changed !== "boolean" ||
        // A change always has its time.
        (row.changed && stateChangedAt === null)
      ) {
        return { status: "unavailable" };
      }
      return {
        status: "ok",
        reference,
        institutionId: row.institutionId,
        state,
        assigneeId,
        stateChangedAt,
        changed: row.changed,
      };
    },

    async escalate(token, reference) {
      if (!isReference(reference)) return { status: "invalid" };
      let rows: readonly Record<string, unknown>[];
      try {
        ({ rows } = await withActor(token, (tx) =>
          tx.query<Record<string, unknown>>(ESCALATE_SQL, [reference]),
        ));
      } catch (error) {
        return refusal(error);
      }
      if (rows.length !== 1) return { status: "unavailable" };
      const row = rows[0]!;
      const escalatedAt = instant(row.escalatedAt);
      if (
        row.reference !== reference ||
        escalatedAt === undefined ||
        typeof row.changed !== "boolean"
      ) {
        return { status: "unavailable" };
      }
      return { status: "ok", reference, escalatedAt, changed: row.changed };
    },

    async mine(token, limit) {
      const page = await readPage(withActor, token, MINE_SQL, limit, ownRowOf);
      return page.status === "ok"
        ? { status: "ok", reports: page.rows, truncated: page.truncated }
        : page;
    },
  };
}
