// SRV-ADMIN-1 (NF-7 OA-3): the log of administrator and operator actions of
// the caller's institution (app.admin_action_log, migration
// 20261215100100_admin_action_log.sql). Only a confirmed administrator reads
// it (ZD403 otherwise, ZD401 without a session). A row is a time, the acting
// role, the kind of action, the role it concerns and the outcome; any other
// value, or a row outside these sets, is "unavailable".
//
// NF-A-DNEVNIK-IMENA-SRV: each row also carries actorName, the name of the
// account that acted (migration 20261221830000; null for the operator and
// for an account without a name), and readPage reads one page of the log,
// filtered by kind of action and period, with the count of all that match.
import type { WithActor } from "../index.ts";

const ACTIONS = [
  "role_confirmed",
  "role_revoked",
  "rule_published",
  "threshold_changed",
  "hold_placed",
  "hold_released",
  "export_requested",
  "export_approved",
] as const;
const ACTOR_ROLES = ["institution_admin", "registry_clerk", "operator"] as const;
const SUBJECT_ROLES = [
  "teacher",
  "institution_admin",
  "network_engineer",
  "registry_clerk",
] as const;
const ROLE_ACTIONS: readonly string[] = ["role_confirmed", "role_revoked"];

export type AdminActionRow = {
  readonly at: string;
  readonly actorRole: (typeof ACTOR_ROLES)[number];
  readonly action: (typeof ACTIONS)[number];
  readonly subjectRole: (typeof SUBJECT_ROLES)[number] | null;
  readonly outcome: "completed";
  /** The name of the account that acted; null for the operator or without a name. */
  readonly actorName: string | null;
};

/** What a page is cut from; every field already checked by the route. */
export type AdminActionFilter = {
  readonly action: (typeof ACTIONS)[number] | null;
  /** Inclusive, as an ISO instant. */
  readonly from: string | null;
  /** Exclusive, as an ISO instant. */
  readonly to: string | null;
  /** Entries before this page (page − 1) × size. */
  readonly offset: number;
  readonly limit: number;
};

type Refused = { status: "unauthenticated" | "forbidden" | "unavailable" };

export type AdminActionLog = {
  /** At most `limit` entries, newest first; `truncated` when more exist. */
  read(
    token: string,
    limit: number,
  ): Promise<{ status: "ok"; entries: AdminActionRow[]; truncated: boolean } | Refused>;
  /**
   * The entries of one page, newest first, and `total`, the number of all
   * entries that match the filter (null when the page is past the last, as
   * the count comes with the rows).
   */
  readPage(
    token: string,
    filter: AdminActionFilter,
  ): Promise<{ status: "ok"; entries: AdminActionRow[]; total: number | null } | Refused>;
};

const member = <T extends string>(values: readonly T[], value: unknown): value is T =>
  typeof value === "string" && (values as readonly string[]).includes(value);

function entryOf(row: Record<string, unknown>): AdminActionRow | undefined {
  const at =
    row.at instanceof Date && !Number.isNaN(row.at.getTime()) ? row.at.toISOString() : undefined;
  if (
    at === undefined ||
    !member(ACTOR_ROLES, row.actorRole) ||
    !member(ACTIONS, row.action) ||
    !(row.subjectRole === null || member(SUBJECT_ROLES, row.subjectRole)) ||
    // A role action names its role; nothing else does.
    ROLE_ACTIONS.includes(row.action) !== (row.subjectRole !== null) ||
    row.outcome !== "completed" ||
    // The operator is never named; a name is never empty.
    !(
      row.actorName === null ||
      (typeof row.actorName === "string" &&
        row.actorName.length >= 3 &&
        row.actorRole !== "operator")
    )
  ) {
    return undefined;
  }
  return {
    at,
    actorRole: row.actorRole,
    action: row.action,
    subjectRole: row.subjectRole,
    outcome: "completed",
    actorName: row.actorName,
  };
}

// SRV-ADMIN-2B: the database log also holds the confirmed roster imports
// (migration 20261217130000), but the published contract of this route is
// closed against a new kind of action (contracts:breaking), so they are left
// out here until the owner decides how they are published (docs/contracts/
// operator-admin-v1.md section 2). The same holds for the completed repairs of
// the network tools (OP-PRAVA-ALATI, migration 20261222090000), for the
// transfers of a leaving mentor's work (NF-A-MENTOR-PRIJENOS-SRV, migration 20261223170000), for
// the confirmed teacher imports (NF-A-UVOZ-NASTAVNIKA-SRV, migration 20261223550000) and for the
// announcements to the institution with their number told (NF-A-OBAVIJEST-SRV, migration 20261223760000)
// and for the offboardings of a person who leaves (PRISTUP-ODLAZAK-SRV, migration 20261224160000)
// and for the end dates of roles given or taken away (PRISTUP-ROK-SRV, migration 20261224310000)
// and for the actions on routes shared with teachers and mentors (ARH-S9d, migration 20261227370000).
const UNPUBLISHED = `action NOT IN ('roster_import_confirmed', 'tool_repair_completed', 'mentorship_transferred', 'teacher_import_confirmed', 'institution_announcement_sent', 'person_offboarded', 'role_expiry_set', 'role_expiry_cleared', 'thesis_stage_changed', 'thesis_form_changed', 'problem_report_status_changed', 'institution_setting_changed', 'course_group_created', 'course_group_teacher_assigned', 'mentor_substitution_ended', 'course_setting_changed')`;
const COLUMNS = `occurred_at AS "at", actor_role AS "actorRole", action, subject_role AS "subjectRole", outcome,
       actor_name AS "actorName"`;
const SQL = `SELECT ${COLUMNS}
  FROM app.admin_action_log()
 WHERE ${UNPUBLISHED} LIMIT $1`;

// The function's own order, spelled out so LIMIT and OFFSET cut the same
// sequence on every page; count(*) OVER () is taken before the cut.
const PAGE_SQL = `SELECT ${COLUMNS}, count(*) OVER () AS "total"
  FROM app.admin_action_log()
 WHERE ${UNPUBLISHED}
   AND ($1::text IS NULL OR action = $1::text)
   AND ($2::timestamptz IS NULL OR occurred_at >= $2::timestamptz)
   AND ($3::timestamptz IS NULL OR occurred_at < $3::timestamptz)
 ORDER BY occurred_at DESC, action, actor_role, subject_role NULLS FIRST, actor_name NULLS FIRST
 LIMIT $4 OFFSET $5`;

function refusalOf(error: unknown): Refused {
  let code: unknown;
  try {
    code = error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    code = undefined;
  }
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "forbidden" };
  return { status: "unavailable" };
}

function totalOf(value: unknown): number | undefined {
  const total = typeof value === "string" && /^\d{1,15}$/.test(value) ? Number(value) : value;
  return typeof total === "number" && Number.isSafeInteger(total) && total >= 1 ? total : undefined;
}

export function createAdminActionLog(withActor: WithActor): AdminActionLog {
  return {
    async read(token, limit) {
      let rows: readonly Record<string, unknown>[];
      try {
        ({ rows } = await withActor(token, (tx) =>
          tx.query<Record<string, unknown>>(SQL, [limit + 1]),
        ));
      } catch (error) {
        return refusalOf(error);
      }
      const entries: AdminActionRow[] = [];
      for (const row of rows.slice(0, limit)) {
        const entry = entryOf(row);
        if (entry === undefined) return { status: "unavailable" };
        entries.push(entry);
      }
      return { status: "ok", entries, truncated: rows.length > limit };
    },
    async readPage(token, filter) {
      let rows: readonly Record<string, unknown>[];
      try {
        ({ rows } = await withActor(token, (tx) =>
          tx.query<Record<string, unknown>>(PAGE_SQL, [
            filter.action,
            filter.from,
            filter.to,
            filter.limit,
            filter.offset,
          ]),
        ));
      } catch (error) {
        return refusalOf(error);
      }
      if (rows.length > filter.limit) return { status: "unavailable" };
      const entries: AdminActionRow[] = [];
      let total: number | null = null;
      for (const row of rows) {
        const entry = entryOf(row);
        const count = totalOf(row.total);
        // Every row carries the same count, at least the rows up to it.
        if (
          entry === undefined ||
          count === undefined ||
          (total !== null && count !== total) ||
          count < filter.offset + rows.length ||
          (filter.action !== null && entry.action !== filter.action)
        ) {
          return { status: "unavailable" };
        }
        total = count;
        entries.push(entry);
      }
      return { status: "ok", entries, total };
    },
  };
}
