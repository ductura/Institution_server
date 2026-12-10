// SRV-DOPUSTENJE-INFRA (Ductus#2064): the permission "infrastructure"
// (migration 20261221910000_infrastructure_permission.sql). Who may grant,
// revoke or list it (the platform operator) and who holds it is the
// database's; this adapter only maps rows and refusals. ZD401, ZD403, ZD404,
// ZD409 and ZD422 become refusals; anything else, or a row outside its class,
// is "unavailable".
import type { WithActor } from "../index.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EVENT_ACTIONS = ["granted", "revoked"] as const;

export type InfrastructurePermissionAction = (typeof EVENT_ACTIONS)[number];

export type InfrastructureGrantRow = {
  readonly permissionId: string;
  readonly userId: string;
  readonly institutionId: string;
  readonly grantedAt: string;
  readonly inForce: boolean;
};

export type InfrastructureEventRow = {
  readonly eventId: string;
  readonly action: InfrastructurePermissionAction;
  readonly permissionId: string;
  readonly userId: string;
  readonly institutionId: string;
  readonly operatorId: string;
  readonly at: string;
};

export type InfrastructurePermissionRefusal = {
  readonly status:
    "unauthenticated" | "forbidden" | "not_found" | "conflict" | "invalid" | "unavailable";
};

export type InfrastructureGrantResult = {
  readonly status: "ok";
  readonly permissionId: string;
  readonly userId: string;
  readonly institutionId: string;
  readonly grantedAt: string;
  readonly changed: boolean;
  readonly operatorId: string;
};

export type InfrastructureRevokeResult = {
  readonly status: "ok";
  readonly permissionId: string | null;
  readonly userId: string;
  readonly institutionId: string;
  readonly revokedAt: string | null;
  readonly changed: boolean;
  readonly operatorId: string;
};

export type InfrastructurePermissions = {
  /** The operator grants the permission to an account; a grant in force stays. */
  grant(
    token: string,
    userId: string,
  ): Promise<InfrastructureGrantResult | InfrastructurePermissionRefusal>;
  /** The operator revokes the account's grant in force; none is no change. */
  revoke(
    token: string,
    userId: string,
  ): Promise<InfrastructureRevokeResult | InfrastructurePermissionRefusal>;
  /** The operator's list: at most `limit` grants in force and log entries; `truncated` when more exist. */
  list(
    token: string,
    limit: number,
  ): Promise<
    | {
        status: "ok";
        grants: InfrastructureGrantRow[];
        events: InfrastructureEventRow[];
        truncated: boolean;
      }
    | InfrastructurePermissionRefusal
  >;
  /** The caller's own grant in force; "forbidden" without one. */
  mine(
    token: string,
  ): Promise<{ status: "ok"; grantedAt: string } | InfrastructurePermissionRefusal>;
};

const REFUSALS = new Map<unknown, InfrastructurePermissionRefusal["status"]>([
  ["ZD401", "unauthenticated"],
  ["ZD403", "forbidden"],
  ["ZD404", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid"],
]);

function refusal(error: unknown): InfrastructurePermissionRefusal {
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

function grantOf(row: Record<string, unknown>): InfrastructureGrantRow | undefined {
  const grantedAt = instant(row.grantedAt);
  if (
    !isUuid(row.permissionId) ||
    !isUuid(row.userId) ||
    !isUuid(row.institutionId) ||
    grantedAt === undefined ||
    typeof row.inForce !== "boolean"
  ) {
    return undefined;
  }
  return {
    permissionId: row.permissionId,
    userId: row.userId,
    institutionId: row.institutionId,
    grantedAt,
    inForce: row.inForce,
  };
}

function eventOf(row: Record<string, unknown>): InfrastructureEventRow | undefined {
  const at = instant(row.at);
  if (
    !isUuid(row.eventId) ||
    typeof row.action !== "string" ||
    !(EVENT_ACTIONS as readonly string[]).includes(row.action) ||
    !isUuid(row.permissionId) ||
    !isUuid(row.userId) ||
    !isUuid(row.institutionId) ||
    !isUuid(row.operatorId) ||
    at === undefined
  ) {
    return undefined;
  }
  return {
    eventId: row.eventId,
    action: row.action as InfrastructurePermissionAction,
    permissionId: row.permissionId,
    userId: row.userId,
    institutionId: row.institutionId,
    operatorId: row.operatorId,
    at,
  };
}

const GRANT_SQL = `SELECT permission_id AS "permissionId", user_id AS "userId", institution_id AS "institutionId",
       granted_at AS "grantedAt", changed, operator_id AS "operatorId"
  FROM app.operator_infrastructure_grant($1)`;
const REVOKE_SQL = `SELECT permission_id AS "permissionId", user_id AS "userId", institution_id AS "institutionId",
       revoked_at AS "revokedAt", changed, operator_id AS "operatorId"
  FROM app.operator_infrastructure_revoke($1)`;
const HOLDERS_SQL = `SELECT permission_id AS "permissionId", user_id AS "userId", institution_id AS "institutionId",
       granted_at AS "grantedAt", in_force AS "inForce"
  FROM app.operator_infrastructure_holders($1)`;
const EVENTS_SQL = `SELECT event_id AS "eventId", kind AS action, permission_id AS "permissionId", user_id AS "userId",
       institution_id AS "institutionId", operator_id AS "operatorId", occurred_at AS at
  FROM app.operator_infrastructure_events($1)`;
const MINE_SQL = 'SELECT granted_at AS "grantedAt" FROM app.my_infrastructure_permission()';

type Rows = readonly Record<string, unknown>[];

const isRefusal = (
  value: Rows | InfrastructurePermissionRefusal,
): value is InfrastructurePermissionRefusal => !Array.isArray(value);

export function createInfrastructurePermissions(withActor: WithActor): InfrastructurePermissions {
  async function query(
    token: string,
    sql: string,
    values: readonly unknown[],
  ): Promise<Rows | InfrastructurePermissionRefusal> {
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
    async grant(token, userId) {
      if (!isUuid(userId)) return { status: "invalid" };
      const rows = await query(token, GRANT_SQL, [userId]);
      if (isRefusal(rows)) return rows;
      if (rows.length !== 1) return { status: "unavailable" };
      const row = rows[0]!;
      const grantedAt = instant(row.grantedAt);
      if (
        !isUuid(row.permissionId) ||
        row.userId !== userId ||
        !isUuid(row.institutionId) ||
        !isUuid(row.operatorId) ||
        grantedAt === undefined ||
        typeof row.changed !== "boolean"
      ) {
        return { status: "unavailable" };
      }
      return {
        status: "ok",
        permissionId: row.permissionId,
        userId,
        institutionId: row.institutionId,
        grantedAt,
        changed: row.changed,
        operatorId: row.operatorId,
      };
    },

    async revoke(token, userId) {
      if (!isUuid(userId)) return { status: "invalid" };
      const rows = await query(token, REVOKE_SQL, [userId]);
      if (isRefusal(rows)) return rows;
      if (rows.length !== 1) return { status: "unavailable" };
      const row = rows[0]!;
      const revokedAt = row.revokedAt === null ? null : instant(row.revokedAt);
      const permissionId = row.permissionId === null ? null : row.permissionId;
      if (
        !(permissionId === null || isUuid(permissionId)) ||
        row.userId !== userId ||
        !isUuid(row.institutionId) ||
        !isUuid(row.operatorId) ||
        revokedAt === undefined ||
        typeof row.changed !== "boolean" ||
        // A change has its grant and its time; no change has neither.
        row.changed !== (permissionId !== null) ||
        row.changed !== (revokedAt !== null)
      ) {
        return { status: "unavailable" };
      }
      return {
        status: "ok",
        permissionId,
        userId,
        institutionId: row.institutionId,
        revokedAt,
        changed: row.changed,
        operatorId: row.operatorId,
      };
    },

    async list(token, limit) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) return { status: "invalid" };
      const holders = await query(token, HOLDERS_SQL, [limit + 1]);
      if (isRefusal(holders)) return holders;
      const logged = await query(token, EVENTS_SQL, [limit + 1]);
      if (isRefusal(logged)) return logged;
      const grants: InfrastructureGrantRow[] = [];
      for (const row of holders.slice(0, limit)) {
        const grant = grantOf(row);
        if (grant === undefined) return { status: "unavailable" };
        grants.push(grant);
      }
      const events: InfrastructureEventRow[] = [];
      for (const row of logged.slice(0, limit)) {
        const event = eventOf(row);
        if (event === undefined) return { status: "unavailable" };
        events.push(event);
      }
      return {
        status: "ok",
        grants,
        events,
        truncated: holders.length > limit || logged.length > limit,
      };
    },

    async mine(token) {
      const rows = await query(token, MINE_SQL, []);
      if (isRefusal(rows)) return rows;
      if (rows.length !== 1) return { status: "unavailable" };
      const grantedAt = instant(rows[0]!.grantedAt);
      if (grantedAt === undefined) return { status: "unavailable" };
      return { status: "ok", grantedAt };
    },
  };
}
