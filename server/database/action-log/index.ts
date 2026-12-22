import type { WithActor } from "../index.ts";
import { shownWorkIds } from "../work-ref/index.ts";

// KONZ-CITANJE-SRV: the reads of the action record (public.action_record of
// the logs database). Two steps, two databases:
//
// 1. scope: app.action_log_scope (main 20261222030000) over withActor says,
//    from the caller's own relations only, whom the caller reads as and over
//    which accounts and subjects; an error of the database is the answer.
// 2. rows: public.scoped_action_records (logs 20261118110000) on the reader
//    pool (ductus_logs_reader) filters and masks the rows of the window for
//    the view; the reader checks every row again and refuses the whole page
//    on any doubt (a row of another view's shape, a seq out of order, a time
//    outside the window).
//
// Names come last, again over withActor (app.action_log_actor_names): only
// staff of the caller's own institution are named.

/**
 * The closed lists of public.action_record (server/log/action-record.ts holds
 * the writer's; action-log.integration.test.ts holds the two equal). Kept here
 * so that the database area does not pull the log service into every job that
 * imports it (scripts/ci/workflow.test.ts).
 */
export const ACTION_LOG_ROW_ACTOR_ROLES = [
  "student",
  "teacher",
  "institution_admin",
  "app_admin",
  "network_engineer",
  "registry_clerk",
  "operator",
] as const;
export const ACTION_LOG_ROW_SYSTEM_JOBS = [
  "signing",
  "submission_verdict",
  "reconstruction",
  "chain_check",
  "daily_root",
  "backup",
  "retention",
] as const;
export const ACTION_LOG_ROW_ACTIONS = [
  "login_succeeded",
  "logout",
  "session_created",
  "session_expired",
  "session_revoked",
  "access_denied",
  "work_read",
  "sessions_viewed",
  "log_read",
  "app_state_changed",
  "infrastructure_permission_granted",
  "infrastructure_permission_revoked",
  "network_tool_run",
  "job_completed",
  "job_failed",
  "assignment_created",
  "assignment_changed",
  "deadline_changed",
  "criteria_changed",
  "grade_given",
  "grade_changed",
  "submission_returned",
  "exam_mode_enabled",
  "accommodation_approved",
] as const;
export const ACTION_LOG_ROW_SUBJECT_KINDS = [
  "none",
  "account",
  "session",
  "institution",
  "work",
  "app_state_change",
  "infrastructure_permission",
  "network_tool_run",
  "assignment",
  "course",
] as const;
type ActionRecordRole = (typeof ACTION_LOG_ROW_ACTOR_ROLES)[number];
type ActionRecordJob = (typeof ACTION_LOG_ROW_SYSTEM_JOBS)[number];
type ActionRecordAction = (typeof ACTION_LOG_ROW_ACTIONS)[number];
type ActionRecordSubjectKind = (typeof ACTION_LOG_ROW_SUBJECT_KINDS)[number];

/** The views of the record: the database's, plus the operator over the institution's. */
export const ACTION_LOG_VIEWS = ["institution", "operator", "course", "own"] as const;
export type ActionLogView = (typeof ACTION_LOG_VIEWS)[number];

/** The most rows one page holds: scoped_action_records' LIMIT. */
export const ACTION_LOG_PAGE = 1000;
/** The longest window scoped_action_records takes: 31 days. */
export const ACTION_LOG_WINDOW_MS = 31 * 24 * 60 * 60 * 1000;
/** The most ids one call of app.action_log_actor_names takes. */
export const ACTION_LOG_NAMES_MAX = 1000;

export type ActionLogScope = {
  readonly viewerId: string;
  readonly viewerRole: "institution_admin" | "operator" | "teacher" | "own";
  readonly institutionId: string;
  readonly accounts: readonly string[];
  readonly subjects: readonly string[];
};

export type ActionLogScopeRead =
  | { readonly status: "ok"; readonly scope: ActionLogScope }
  | {
      readonly status:
        "unauthenticated" | "forbidden" | "not_found" | "invalid_input" | "unavailable";
    };

export type ActionLogWindow = {
  /** Inclusive. */
  readonly from: Date;
  /** Exclusive. */
  readonly to: Date;
  /** The seq the page starts after; 0 for the first page. */
  readonly after: number;
};

export type ActionLogRow = {
  readonly seq: number;
  readonly at: Date;
  readonly actorKind: "account" | "system";
  readonly actorId: string | null;
  readonly actorRole: ActionRecordRole | null;
  readonly systemJob: ActionRecordJob | null;
  readonly action: ActionRecordAction;
  readonly subjectKind: ActionRecordSubjectKind;
  readonly subjectId: string | null;
  readonly requestId: string | null;
  readonly sessionId: string | null;
  /** KONZ-UREDJAJ-SRV: the device label the server issued for the session. */
  readonly deviceLabel: string | null;
};

export type ActorName = {
  readonly userId: string;
  readonly givenName: string;
  readonly familyName: string;
};

export type ActionLogReader = {
  scope(token: string, view: ActionLogView, courseId: string | null): Promise<ActionLogScopeRead>;
  /** One page of the view over the scope; throws on any row it cannot vouch for. */
  rows(
    view: ActionLogView,
    scope: ActionLogScope,
    window: ActionLogWindow,
  ): Promise<ActionLogRow[]>;
  /**
   * The rows as the caller may see them: a work under the id shown to the caller. A course row of
   * a work that the caller may not be shown is left out, so take the end of the page from `rows`.
   */
  shown(token: string, view: ActionLogView, rows: readonly ActionLogRow[]): Promise<ActionLogRow[]>;
  /** The names of those ids that are staff of the caller's institution; throws on doubt. */
  names(token: string, ids: readonly string[]): Promise<ActorName[]>;
};

/** What the reader uses of the logs reader pool: one parameterised statement. */
export type ActionLogQuery = (
  text: string,
  values: readonly unknown[],
) => Promise<{ readonly rows: readonly unknown[] }>;

const SCOPE_SQL = `SELECT viewer_id AS "viewerId", viewer_role AS "viewerRole",
       institution_id AS "institutionId", accounts::text[] AS accounts, subjects
  FROM app.action_log_scope($1::text, $2::uuid)`;

const NAMES_SQL = `SELECT user_id AS "userId", given_name AS "givenName", family_name AS "familyName"
  FROM app.action_log_actor_names($1::uuid[])`;

const ROWS_SQL = `SELECT seq::text AS seq, at, actor_kind AS "actorKind", actor_id AS "actorId",
       actor_role AS "actorRole", system_job AS "systemJob", action,
       subject_kind AS "subjectKind", subject_id AS "subjectId",
       request_id AS "requestId", session_id AS "sessionId", device_label AS "deviceLabel"
  FROM public.scoped_action_records($1::text, $2::uuid, $3::uuid[], $4::text[],
                                    $5::timestamptz, $6::timestamptz, $7::bigint)`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const DIGITS = /^[1-9][0-9]*$/u;
const CHANGE_ID = /^[1-9][0-9]{0,17}$/u;
const SESSION_ACTIONS: ReadonlySet<string> = new Set([
  "login_succeeded",
  "logout",
  "session_created",
  "session_expired",
  "session_revoked",
]);

/** The database's view: the operator reads the institution's. */
const DATABASE_VIEW = {
  institution: "institution",
  operator: "institution",
  course: "course",
  own: "own",
} as const satisfies Record<ActionLogView, string>;

const VIEWER_ROLE = {
  institution: "institution_admin",
  operator: "operator",
  course: "teacher",
  own: "own",
} as const satisfies Record<ActionLogView, ActionLogScope["viewerRole"]>;

const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === "string" && (list as readonly string[]).includes(value);
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;

function codeOf(error: unknown): unknown {
  try {
    return error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

function invalid(): never {
  throw new Error("action log: invalid row");
}

/** The scope row, or undefined when it is not the one the view asked for. */
function scopeOf(view: ActionLogView, rows: readonly unknown[]): ActionLogScope | undefined {
  if (rows.length !== 1 || !isPlainObject(rows[0])) return undefined;
  const { viewerId, viewerRole, institutionId, accounts, subjects } = rows[0];
  if (!isUuid(viewerId) || !isUuid(institutionId) || viewerRole !== VIEWER_ROLE[view]) {
    return undefined;
  }
  if (!Array.isArray(accounts) || !accounts.every(isUuid)) return undefined;
  if (!Array.isArray(subjects) || !subjects.every(isUuid)) return undefined;
  return {
    viewerId,
    viewerRole: VIEWER_ROLE[view],
    institutionId,
    accounts: accounts as string[],
    subjects: subjects as string[],
  };
}

/**
 * One row, checked as public.action_record's CHECKs and the view's masks
 * hold it: a view never gets a column its mask leaves out.
 */
function rowOf(
  view: ActionLogView,
  scope: ActionLogScope,
  window: ActionLogWindow,
  raw: unknown,
): ActionLogRow {
  if (!isPlainObject(raw)) invalid();
  const { seq: text, at, actorKind, actorId, actorRole, systemJob, action } = raw;
  const { subjectKind, subjectId, requestId, sessionId, deviceLabel } = raw;
  if (typeof text !== "string" || !DIGITS.test(text)) invalid();
  const seq = Number(text);
  if (!Number.isSafeInteger(seq)) invalid();
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) invalid();
  if (at.getTime() < window.from.getTime() || at.getTime() >= window.to.getTime()) invalid();
  if (!oneOf(ACTION_LOG_ROW_ACTIONS, action)) invalid();
  if (!oneOf(ACTION_LOG_ROW_SUBJECT_KINDS, subjectKind)) invalid();
  const idOk = (value: unknown) => value === null || isUuid(value);
  if (!idOk(actorId) || !idOk(requestId) || !idOk(sessionId) || !idOk(deviceLabel)) invalid();
  if (deviceLabel !== null && actorKind !== "account") invalid();
  if (subjectKind === "none" ? subjectId !== null : typeof subjectId !== "string") invalid();
  if (
    typeof subjectId === "string" &&
    !(subjectKind === "app_state_change" ? CHANGE_ID.test(subjectId) : UUID.test(subjectId))
  ) {
    invalid();
  }
  let role: ActionRecordRole | null = null;
  let job: ActionRecordJob | null = null;
  if (actorKind === "account") {
    if (!oneOf(ACTION_LOG_ROW_ACTOR_ROLES, actorRole) || systemJob !== null) invalid();
    role = actorRole;
  } else if (actorKind === "system") {
    if (actorId !== null || actorRole !== null || !oneOf(ACTION_LOG_ROW_SYSTEM_JOBS, systemJob)) {
      invalid();
    }
    job = systemJob;
  } else {
    invalid();
  }
  // The masks of each view (scoped_action_records), held again here.
  const viewer = scope.viewerId;
  if (view === "course") {
    if (requestId !== null || sessionId !== null || deviceLabel !== null) invalid();
    if (action === "access_denied") invalid();
    const onCourse =
      subjectKind === "course" || subjectKind === "assignment" || subjectKind === "work";
    if (role === "student" || !onCourse) invalid();
  } else if (view === "own") {
    if (requestId !== null || action === "access_denied") invalid();
    const mine = actorKind === "account" && actorId === viewer;
    if (mine) {
      if (!SESSION_ACTIONS.has(action)) invalid();
    } else {
      if (sessionId !== null || deviceLabel !== null) invalid();
      if (role === "student" && actorId !== null) invalid();
      const onMine =
        subjectKind === "account"
          ? subjectId === viewer
          : subjectKind === "session" || subjectKind === "work";
      if (!onMine) invalid();
    }
  } else if (role === "student") {
    invalid();
  } else if (actorKind === "system" && !(subjectKind === "none" || subjectKind === "institution")) {
    invalid();
  }
  return {
    seq,
    at,
    actorKind,
    actorId: actorId as string | null,
    actorRole: role,
    systemJob: job,
    action,
    subjectKind,
    subjectId: subjectId as string | null,
    requestId: requestId as string | null,
    sessionId: sessionId as string | null,
    deviceLabel: deviceLabel as string | null,
  };
}

/** The reader over main's withActor and the logs reader pool. */
export function createActionLogReader(withActor: WithActor, logs: ActionLogQuery): ActionLogReader {
  return {
    async scope(token, view, courseId) {
      let rows: readonly unknown[];
      try {
        rows = await withActor(
          token,
          async (tx) =>
            (await tx.query(SCOPE_SQL, [view, view === "course" ? courseId : null])).rows,
        );
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD401") return { status: "unauthenticated" };
        if (code === "ZD403") return { status: "forbidden" };
        if (code === "ZD404") return { status: "not_found" };
        if (code === "ZD422") return { status: "invalid_input" };
        return { status: "unavailable" };
      }
      const scope = scopeOf(view, rows);
      return scope === undefined ? { status: "unavailable" } : { status: "ok", scope };
    },

    async rows(view, scope, window) {
      const { rows } = await logs(ROWS_SQL, [
        DATABASE_VIEW[view],
        scope.viewerId,
        [...scope.accounts],
        [...scope.subjects],
        window.from.toISOString(),
        window.to.toISOString(),
        String(window.after),
      ]);
      if (rows.length > ACTION_LOG_PAGE) throw new Error("action log: page too long");
      let previous = window.after;
      return rows.map((raw) => {
        const row = rowOf(view, scope, window, raw);
        if (row.seq <= previous) invalid();
        previous = row.seq;
        return row;
      });
    },

    async shown(token, view, rows) {
      if (view === "own") return [...rows];
      const works = rows.flatMap((row) =>
        row.subjectKind === "work" && row.subjectId !== null ? [row.subjectId] : [],
      );
      if (works.length === 0) return [...rows];
      const ids = await withActor(token, (tx) => shownWorkIds(tx, [...new Set(works)]));
      return rows.flatMap((row) => {
        if (row.subjectKind !== "work" || row.subjectId === null) return [row];
        const subjectId = ids.get(row.subjectId);
        if (subjectId !== undefined) return [{ ...row, subjectId }];
        return view === "course" ? [] : [row];
      });
    },

    async names(token, ids) {
      const unique = [...new Set(ids)];
      if (unique.length === 0) return [];
      if (unique.length > ACTION_LOG_NAMES_MAX || !unique.every(isUuid)) {
        throw new Error("action log: invalid names request");
      }
      const rows = await withActor(token, async (tx) => (await tx.query(NAMES_SQL, [unique])).rows);
      const asked = new Set(unique);
      const seen = new Set<string>();
      return rows.map((raw): ActorName => {
        if (!isPlainObject(raw)) invalid();
        const { userId, givenName, familyName } = raw;
        if (!isUuid(userId) || !asked.has(userId) || seen.has(userId)) invalid();
        if (typeof givenName !== "string" || typeof familyName !== "string") invalid();
        if (givenName.length < 1 || givenName.length > 255) invalid();
        if (familyName.length < 1 || familyName.length > 255) invalid();
        seen.add(userId);
        return { userId, givenName, familyName };
      });
    },
  };
}
