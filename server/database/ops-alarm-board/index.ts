// NF-O-ALARMI-SRV (Ductus#2064): the operator's board of alarms and incidents
// (migration 20261221990000_ops_alarm_board.sql). Who may read or write it
// (the platform operator) and which institution reads a notice (the caller's
// own, from its session) is the database's; this adapter only checks input
// before the call and maps rows and refusals. ZD401, ZD403, ZD404, ZD409 and
// ZD422 become refusals; anything else, or a row outside its shape, is
// "unavailable".
import {
  canOpenIn,
  isOperatorText,
  isOpsIncidentState,
  isOpsJournalKind,
  journalShapeHolds,
  OPS_ALARM_KINDS,
  OPS_NOTE_MAX,
  OPS_PUBLIC_MESSAGE_MAX,
  type OpsAlarmCategory,
  type OpsAlarmKind,
  type OpsIncidentState,
  type OpsJournalKind,
} from "../../domain/index.ts";
import type { WithActor } from "../index.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The most rows one list asks for; the database takes one more to tell more exist. */
export const OPS_BOARD_LIMIT = 1000;

export type OpsBoardAlarmRow = {
  readonly alarmId: string;
  readonly kind: OpsAlarmKind;
  readonly category: OpsAlarmCategory;
  readonly firstRaisedAt: string;
  readonly lastRaisedAt: string;
  readonly raiseCount: number;
  readonly resolvedAt: string | null;
  readonly acknowledgedAt: string | null;
  readonly acknowledgedBy: string | null;
};

export type OpsIncidentRow = {
  readonly incidentId: string;
  readonly institutionId: string | null;
  readonly alarmId: string | null;
  readonly state: OpsIncidentState;
  readonly publicMessage: string | null;
  readonly openedAt: string;
  readonly updatedAt: string;
  readonly resolvedAt: string | null;
};

export type OpsJournalRow = {
  readonly entryId: string;
  readonly kind: OpsJournalKind;
  readonly alarmId: string | null;
  readonly incidentId: string | null;
  readonly state: OpsIncidentState | null;
  readonly note: string | null;
  readonly publicMessage: string | null;
  readonly operatorId: string;
  readonly at: string;
};

export type ServiceNoticeRow = {
  readonly incidentId: string;
  readonly everyone: boolean;
  readonly state: OpsIncidentState;
  readonly message: string;
  readonly openedAt: string;
  readonly updatedAt: string;
  readonly resolvedAt: string | null;
};

export type OpsBoardRefusal = {
  readonly status:
    "unauthenticated" | "forbidden" | "not_found" | "conflict" | "invalid" | "unavailable";
};

export type OpsIncidentOpenInput = {
  readonly institutionId: string | null;
  readonly alarmId: string | null;
  readonly state: string;
  readonly note: string;
  readonly publicMessage: string | null;
  /** ARH-S9b: the key of one press of the button, in lower case; absent means a new request. */
  readonly requestKey?: string | undefined;
};

export type OpsIncidentUpdateInput = {
  readonly incidentId: string;
  readonly state: string;
  readonly note: string;
  readonly publicMessage: string | null;
  /** ARH-S9b: the key of one press of the button, in lower case; absent means a new request. */
  readonly requestKey?: string | undefined;
};

export type OpsAcknowledgment = {
  readonly status: "ok";
  readonly alarmId: string;
  readonly acknowledgedAt: string;
  readonly acknowledgedBy: string;
  readonly changed: boolean;
  /** The operator who called, for the record of the action. */
  readonly operatorId: string;
};

export type OpsIncidentChange = {
  readonly status: "ok";
  readonly incident: OpsIncidentRow;
  readonly operatorId: string;
};

export type OpsAlarmBoard = {
  /** The operator's alarms, open first: at most `limit`, `truncated` when more exist. */
  alarms(
    token: string,
    limit: number,
  ): Promise<{ status: "ok"; alarms: OpsBoardAlarmRow[]; truncated: boolean } | OpsBoardRefusal>;
  /** The operator acknowledges an alarm; one already acknowledged stays. */
  acknowledge(token: string, alarmId: string): Promise<OpsAcknowledgment | OpsBoardRefusal>;
  /** The operator's incidents and journal: at most `limit` of each. */
  incidents(
    token: string,
    limit: number,
  ): Promise<
    | { status: "ok"; incidents: OpsIncidentRow[]; journal: OpsJournalRow[]; truncated: boolean }
    | OpsBoardRefusal
  >;
  /** The operator opens an incident. */
  open(token: string, input: OpsIncidentOpenInput): Promise<OpsIncidentChange | OpsBoardRefusal>;
  /** The operator updates an incident that is not resolved. */
  update(
    token: string,
    input: OpsIncidentUpdateInput,
  ): Promise<OpsIncidentChange | OpsBoardRefusal>;
  /** The public messages for the caller's own institution and for all. */
  notices(token: string): Promise<{ status: "ok"; notices: ServiceNoticeRow[] } | OpsBoardRefusal>;
};

const REFUSALS = new Map<unknown, OpsBoardRefusal["status"]>([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid"],
]);

function refusal(error: unknown): OpsBoardRefusal {
  let code: unknown;
  try {
    code = error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    code = undefined;
  }
  return { status: REFUSALS.get(code) ?? "unavailable" };
}

const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isUuidOrNull = (value: unknown): value is string | null => value === null || isUuid(value);

function instant(value: unknown): string | undefined {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : undefined;
}

/** An instant, null for null, undefined for anything else. */
function instantOrNull(value: unknown): string | null | undefined {
  return value === null ? null : instant(value);
}

const isText = (value: unknown, max: number): value is string => isOperatorText(value, max);
const isMessageOrNull = (value: unknown): value is string | null =>
  value === null || isText(value, OPS_PUBLIC_MESSAGE_MAX);

function alarmOf(row: Record<string, unknown>): OpsBoardAlarmRow | undefined {
  const firstRaisedAt = instant(row.firstRaisedAt);
  const lastRaisedAt = instant(row.lastRaisedAt);
  const resolvedAt = instantOrNull(row.resolvedAt);
  const acknowledgedAt = instantOrNull(row.acknowledgedAt);
  if (
    !isUuid(row.alarmId) ||
    typeof row.kind !== "string" ||
    !(OPS_ALARM_KINDS as readonly string[]).includes(row.kind) ||
    (row.category !== "operational" && row.category !== "security") ||
    firstRaisedAt === undefined ||
    lastRaisedAt === undefined ||
    resolvedAt === undefined ||
    acknowledgedAt === undefined ||
    !Number.isInteger(row.raiseCount) ||
    (row.raiseCount as number) < 1 ||
    (row.raiseCount as number) > 2147483647 ||
    !isUuidOrNull(row.acknowledgedBy) ||
    // An acknowledgment has its time and its operator, or neither.
    (acknowledgedAt === null) !== (row.acknowledgedBy === null)
  ) {
    return undefined;
  }
  return {
    alarmId: row.alarmId,
    kind: row.kind as OpsAlarmKind,
    category: row.category,
    firstRaisedAt,
    lastRaisedAt,
    raiseCount: row.raiseCount as number,
    resolvedAt,
    acknowledgedAt,
    acknowledgedBy: row.acknowledgedBy,
  };
}

function incidentOf(row: Record<string, unknown>): OpsIncidentRow | undefined {
  const openedAt = instant(row.openedAt);
  const updatedAt = instant(row.updatedAt);
  const resolvedAt = instantOrNull(row.resolvedAt);
  if (
    !isUuid(row.incidentId) ||
    !isUuidOrNull(row.institutionId) ||
    !isUuidOrNull(row.alarmId) ||
    !isOpsIncidentState(row.state) ||
    !isMessageOrNull(row.publicMessage) ||
    openedAt === undefined ||
    updatedAt === undefined ||
    resolvedAt === undefined ||
    // Resolved is the one state with a time of resolution.
    (row.state === "resolved") !== (resolvedAt !== null)
  ) {
    return undefined;
  }
  return {
    incidentId: row.incidentId,
    institutionId: row.institutionId,
    alarmId: row.alarmId,
    state: row.state,
    publicMessage: row.publicMessage,
    openedAt,
    updatedAt,
    resolvedAt,
  };
}

function journalOf(row: Record<string, unknown>): OpsJournalRow | undefined {
  const at = instant(row.at);
  if (
    !isUuid(row.entryId) ||
    !isOpsJournalKind(row.kind) ||
    !isUuidOrNull(row.alarmId) ||
    !isUuidOrNull(row.incidentId) ||
    !(row.state === null || isOpsIncidentState(row.state)) ||
    !(row.note === null || isText(row.note, OPS_NOTE_MAX)) ||
    !isMessageOrNull(row.publicMessage) ||
    !isUuid(row.operatorId) ||
    at === undefined
  ) {
    return undefined;
  }
  const entry: OpsJournalRow = {
    entryId: row.entryId,
    kind: row.kind,
    alarmId: row.alarmId,
    incidentId: row.incidentId,
    state: row.state,
    note: row.note,
    publicMessage: row.publicMessage,
    operatorId: row.operatorId,
    at,
  };
  return journalShapeHolds(entry) ? entry : undefined;
}

function noticeOf(row: Record<string, unknown>): ServiceNoticeRow | undefined {
  const openedAt = instant(row.openedAt);
  const updatedAt = instant(row.updatedAt);
  const resolvedAt = instantOrNull(row.resolvedAt);
  if (
    !isUuid(row.incidentId) ||
    typeof row.everyone !== "boolean" ||
    !isOpsIncidentState(row.state) ||
    !isText(row.message, OPS_PUBLIC_MESSAGE_MAX) ||
    openedAt === undefined ||
    updatedAt === undefined ||
    resolvedAt === undefined ||
    (row.state === "resolved") !== (resolvedAt !== null)
  ) {
    return undefined;
  }
  return {
    incidentId: row.incidentId,
    everyone: row.everyone,
    state: row.state,
    message: row.message,
    openedAt,
    updatedAt,
    resolvedAt,
  };
}

const ALARMS_SQL = `SELECT alarm_id AS "alarmId", kind, category, first_raised_at AS "firstRaisedAt",
       last_raised_at AS "lastRaisedAt", raise_count AS "raiseCount", resolved_at AS "resolvedAt",
       acknowledged_at AS "acknowledgedAt", acknowledged_by AS "acknowledgedBy"
  FROM app.operator_ops_alarms($1)`;
const ACKNOWLEDGE_SQL = `SELECT alarm_id AS "alarmId", acknowledged_at AS "acknowledgedAt",
       acknowledged_by AS "acknowledgedBy", changed, operator_id AS "operatorId"
  FROM app.operator_ops_alarm_acknowledge($1)`;
const INCIDENT_COLUMNS = `incident_id AS "incidentId", institution_id AS "institutionId", alarm_id AS "alarmId",
       state, public_message AS "publicMessage", opened_at AS "openedAt", updated_at AS "updatedAt",
       resolved_at AS "resolvedAt"`;
const OPEN_SQL = `SELECT ${INCIDENT_COLUMNS}, operator_id AS "operatorId"
  FROM app.operator_ops_incident_open($1, $2, $3, $4, $5)`;
// With a request key a repeat answers with the incident as it is now and says so in `replayed`.
const OPEN_WITH_KEY_SQL = `SELECT ${INCIDENT_COLUMNS}, operator_id AS "operatorId", replayed
  FROM app.operator_ops_incident_open_with_key($1, $2, $3, $4, $5, $6)`;
const UPDATE_SQL = `SELECT ${INCIDENT_COLUMNS}, operator_id AS "operatorId"
  FROM app.operator_ops_incident_update($1, $2, $3, $4)`;
const UPDATE_WITH_KEY_SQL = `SELECT ${INCIDENT_COLUMNS}, operator_id AS "operatorId", replayed
  FROM app.operator_ops_incident_update_with_key($1, $2, $3, $4, $5)`;
const INCIDENTS_SQL = `SELECT ${INCIDENT_COLUMNS} FROM app.operator_ops_incidents($1)`;
const JOURNAL_SQL = `SELECT entry_id AS "entryId", kind, alarm_id AS "alarmId", incident_id AS "incidentId",
       state, note, public_message AS "publicMessage", operator_id AS "operatorId", occurred_at AS at
  FROM app.operator_ops_journal($1)`;
const NOTICES_SQL = `SELECT incident_id AS "incidentId", everyone, state, public_message AS message,
       opened_at AS "openedAt", updated_at AS "updatedAt", resolved_at AS "resolvedAt"
  FROM app.my_ops_notices()`;

type Rows = readonly Record<string, unknown>[];

const isRefusal = (value: Rows | OpsBoardRefusal): value is OpsBoardRefusal =>
  !Array.isArray(value);

const validLimit = (limit: number): boolean =>
  Number.isInteger(limit) && limit >= 1 && limit <= OPS_BOARD_LIMIT;

function mapAll<T>(
  rows: Rows,
  map: (row: Record<string, unknown>) => T | undefined,
): T[] | undefined {
  const out: T[] = [];
  for (const row of rows) {
    const mapped = map(row);
    if (mapped === undefined) return undefined;
    out.push(mapped);
  }
  return out;
}

function changeOf(rows: Rows): OpsIncidentChange | OpsBoardRefusal {
  if (rows.length !== 1) return { status: "unavailable" };
  const row = rows[0]!;
  const incident = incidentOf(row);
  if (incident === undefined || !isUuid(row.operatorId)) return { status: "unavailable" };
  return { status: "ok", incident, operatorId: row.operatorId };
}

/** The state a repeated request finds may be a later one; any other answer must have the asked one. */
const inAskedState = (rows: Rows, state: string): boolean =>
  rows[0]?.replayed === true || rows[0]?.state === state;

export function createOpsAlarmBoard(withActor: WithActor): OpsAlarmBoard {
  async function query(
    token: string,
    sql: string,
    values: readonly unknown[],
  ): Promise<Rows | OpsBoardRefusal> {
    try {
      const { rows } = await withActor(token, (tx) =>
        tx.query<Record<string, unknown>>(sql, [...values]),
      );
      return rows;
    } catch (error) {
      return refusal(error);
    }
  }

  return {
    async alarms(token, limit) {
      if (!validLimit(limit)) return { status: "invalid" };
      const rows = await query(token, ALARMS_SQL, [limit + 1]);
      if (isRefusal(rows)) return rows;
      const alarms = mapAll(rows.slice(0, limit), alarmOf);
      if (alarms === undefined) return { status: "unavailable" };
      return { status: "ok", alarms, truncated: rows.length > limit };
    },

    async acknowledge(token, alarmId) {
      if (!isUuid(alarmId)) return { status: "invalid" };
      const rows = await query(token, ACKNOWLEDGE_SQL, [alarmId]);
      if (isRefusal(rows)) return rows;
      if (rows.length !== 1) return { status: "unavailable" };
      const row = rows[0]!;
      const acknowledgedAt = instant(row.acknowledgedAt);
      if (
        row.alarmId !== alarmId ||
        acknowledgedAt === undefined ||
        !isUuid(row.acknowledgedBy) ||
        !isUuid(row.operatorId) ||
        typeof row.changed !== "boolean" ||
        // A new acknowledgment is the caller's own.
        (row.changed && row.acknowledgedBy !== row.operatorId)
      ) {
        return { status: "unavailable" };
      }
      return {
        status: "ok",
        alarmId,
        acknowledgedAt,
        acknowledgedBy: row.acknowledgedBy,
        changed: row.changed,
        operatorId: row.operatorId,
      };
    },

    async incidents(token, limit) {
      if (!validLimit(limit)) return { status: "invalid" };
      const incidentRows = await query(token, INCIDENTS_SQL, [limit + 1]);
      if (isRefusal(incidentRows)) return incidentRows;
      const journalRows = await query(token, JOURNAL_SQL, [limit + 1]);
      if (isRefusal(journalRows)) return journalRows;
      const incidents = mapAll(incidentRows.slice(0, limit), incidentOf);
      const journal = mapAll(journalRows.slice(0, limit), journalOf);
      if (incidents === undefined || journal === undefined) return { status: "unavailable" };
      return {
        status: "ok",
        incidents,
        journal,
        truncated: incidentRows.length > limit || journalRows.length > limit,
      };
    },

    async open(token, input) {
      if (
        !isUuidOrNull(input.institutionId) ||
        !isUuidOrNull(input.alarmId) ||
        !canOpenIn(input.state) ||
        !isText(input.note, OPS_NOTE_MAX) ||
        !isMessageOrNull(input.publicMessage)
      ) {
        return { status: "invalid" };
      }
      const { requestKey } = input;
      const content = [
        input.institutionId,
        input.alarmId,
        input.state,
        input.note,
        input.publicMessage,
      ];
      const rows =
        requestKey === undefined
          ? await query(token, OPEN_SQL, content)
          : await query(token, OPEN_WITH_KEY_SQL, [requestKey, ...content]);
      if (isRefusal(rows)) {
        // With a key ZD409 is only the key with other content; the route declares no 409.
        return requestKey !== undefined && rows.status === "conflict"
          ? { status: "invalid" }
          : rows;
      }
      const change = changeOf(rows);
      if (
        change.status === "ok" &&
        (change.incident.institutionId !== input.institutionId ||
          change.incident.alarmId !== input.alarmId ||
          !inAskedState(rows, input.state))
      ) {
        return { status: "unavailable" };
      }
      return change;
    },

    async update(token, input) {
      if (
        !isUuid(input.incidentId) ||
        !isOpsIncidentState(input.state) ||
        !isText(input.note, OPS_NOTE_MAX) ||
        !isMessageOrNull(input.publicMessage)
      ) {
        return { status: "invalid" };
      }
      const { incidentId, requestKey } = input;
      const content = [input.state, input.note, input.publicMessage];
      const rows =
        requestKey === undefined
          ? await query(token, UPDATE_SQL, [incidentId, ...content])
          : await query(token, UPDATE_WITH_KEY_SQL, [incidentId, requestKey, ...content]);
      if (isRefusal(rows)) return rows;
      const change = changeOf(rows);
      if (
        change.status === "ok" &&
        (change.incident.incidentId !== incidentId || !inAskedState(rows, input.state))
      ) {
        return { status: "unavailable" };
      }
      return change;
    },

    async notices(token) {
      const rows = await query(token, NOTICES_SQL, []);
      if (isRefusal(rows)) return rows;
      const notices = mapAll(rows, noticeOf);
      if (notices === undefined) return { status: "unavailable" };
      return { status: "ok", notices };
    },
  };
}
