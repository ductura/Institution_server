import { types } from "node:util";

/**
 * KONZ-ZAPIS-SRV: the one record form of the operator console, stored in
 * public.action_record of the logs database (db/logs/migrations/
 * 20261118040000_action_record.sql), append-only and chained as log_entry.
 *
 * A record says who acted (an account and the role it acted in at that
 * moment, or a job of the system), what (an action of a closed list), to what
 * (a kind of subject of a closed list and its id), when (the request id; the
 * time is the database's) and from where (the session id, never a cookie or
 * its token). Every value is a lowercase UUID (the change of the application
 * state: a whole number) or a code of a closed list, so
 * the text of a work, a password, an OIB or an AAI e-mail has no place in it.
 * The lists and rules below are the migration's CHECKs; action-record.test.ts
 * reads the migration and fails when the two differ.
 *
 * `record` checks and hands the row to the store without waiting: an action's
 * answer never waits for the log, and a store that fails loses only that row.
 */

export const ACTION_RECORD_ACTOR_ROLES = Object.freeze([
  "student",
  "teacher",
  "institution_admin",
  "app_admin",
  "network_engineer",
  "registry_clerk",
  "operator",
] as const);

export const ACTION_RECORD_SYSTEM_JOBS = Object.freeze([
  "signing",
  "submission_verdict",
  "reconstruction",
  "chain_check",
  "daily_root",
  "backup",
  "retention",
] as const);

/** The events of login and access: they always name the account and its session. */
export const ACTION_RECORD_SESSION_ACTIONS = Object.freeze([
  "login_succeeded",
  "logout",
  "session_created",
  "session_expired",
  "session_revoked",
  "access_denied",
  "work_read",
] as const);

/** Only a job of the system completes or fails a job. */
export const ACTION_RECORD_JOB_ACTIONS = Object.freeze(["job_completed", "job_failed"] as const);

/**
 * KONZ-NASTAVA-SRV (db/logs/migrations/20261118100000_action_record_teaching.sql):
 * the actions of teaching. Always an account acting as a teacher, on an
 * assignment or a work. exam_mode_enabled and accommodation_approved are part
 * of the form already; no route does either yet.
 */
export const ACTION_RECORD_TEACHING_ACTIONS = Object.freeze([
  "assignment_created",
  "assignment_changed",
  "deadline_changed",
  "criteria_changed",
  "grade_given",
  "grade_changed",
  "submission_returned",
  "exam_mode_enabled",
  "accommodation_approved",
] as const);

/** The subjects a teaching action may be on. */
export const ACTION_RECORD_TEACHING_SUBJECT_KINDS = Object.freeze(["assignment", "work"] as const);

export const ACTION_RECORD_ACTIONS = Object.freeze([
  ...ACTION_RECORD_SESSION_ACTIONS,
  "sessions_viewed",
  "log_read",
  "app_state_changed",
  "infrastructure_permission_granted",
  "infrastructure_permission_revoked",
  "network_tool_run",
  ...ACTION_RECORD_JOB_ACTIONS,
  ...ACTION_RECORD_TEACHING_ACTIONS,
] as const);

export const ACTION_RECORD_SUBJECT_KINDS = Object.freeze([
  "none",
  "account",
  "session",
  "institution",
  "work",
  "app_state_change",
  "infrastructure_permission",
  "network_tool_run",
  "assignment",
  // KONZ-CITANJE-SRV (logs 20261118110000): a course (a teacher's read of its log).
  "course",
] as const);

export type ActionRecordRole = (typeof ACTION_RECORD_ACTOR_ROLES)[number];
export type ActionRecordJob = (typeof ACTION_RECORD_SYSTEM_JOBS)[number];
export type ActionRecordAction = (typeof ACTION_RECORD_ACTIONS)[number];
export type ActionRecordSubjectKind = (typeof ACTION_RECORD_SUBJECT_KINDS)[number];
export type ActionRecordTeachingAction = (typeof ACTION_RECORD_TEACHING_ACTIONS)[number];
export type ActionRecordTeachingSubjectKind = (typeof ACTION_RECORD_TEACHING_SUBJECT_KINDS)[number];

/** A checked record: one row of public.action_record, without id, time and chain. */
export type ActionRecordRow = {
  readonly actorKind: "account" | "system";
  readonly actorId: string | null;
  readonly actorRole: ActionRecordRole | null;
  readonly systemJob: ActionRecordJob | null;
  readonly action: ActionRecordAction;
  readonly subjectKind: ActionRecordSubjectKind;
  readonly subjectId: string | null;
  readonly requestId: string | null;
  readonly sessionId: string | null;
  /**
   * KONZ-UREDJAJ-SRV: the device of the session, issued by the server
   * (server/session deviceLabel, a UUID of version 8), never by the client;
   * null without a session cookie. Only an account carries one.
   */
  readonly deviceLabel: string | null;
};

export const ACTION_RECORD_ERROR_CODES = Object.freeze(["ACTION_RECORD_REFUSED"] as const);

export type ActionRecordResult =
  | { readonly ok: true; readonly value: ActionRecordRow }
  // Never shown to a person: a refused record is a fault of the caller, so
  // the refusal carries a code and no message key.
  | { readonly ok: false; readonly error: { readonly code: "ACTION_RECORD_REFUSED" } };

/** The port to the logs database; `actionRecordStoreFor` is the real one. */
export type ActionRecordStore = { append(row: ActionRecordRow): unknown };

export type ActionRecorder = (input: unknown) => ActionRecordResult;

const REFUSED: ActionRecordResult = Object.freeze({
  ok: false,
  error: Object.freeze({ code: "ACTION_RECORD_REFUSED" as const }),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
/** The shape deviceLabel gives: a lowercase UUID of version 8 and the RFC 9562 variant. */
const DEVICE_LABEL = /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

const KEYS = [
  "actorKind",
  "actorId",
  "actorRole",
  "systemJob",
  "action",
  "subjectKind",
  "subjectId",
  "requestId",
  "sessionId",
  "deviceLabel",
] as const;
const REQUIRED: ReadonlySet<string> = new Set(["actorKind", "action", "subjectKind"]);

/** Own data properties of a plain object with known keys only, read without running caller code. */
function readInput(input: unknown): Map<string, unknown> | undefined {
  if (typeof input !== "object" || input === null || types.isProxy(input)) return undefined;
  const proto: unknown = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) return undefined;
  const read = new Map<string, unknown>();
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== "string" || !(KEYS as readonly string[]).includes(key)) return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (descriptor === undefined || !("value" in descriptor)) return undefined;
    read.set(key, descriptor.value);
  }
  for (const key of REQUIRED) if (!read.has(key)) return undefined;
  return read;
}

const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === "string" && (list as readonly string[]).includes(value);

/** A lowercase UUID, null for a missing or null value, undefined for anything else. */
function idOf(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  return typeof value === "string" && UUID.test(value) ? value : undefined;
}

/** A device label, null for a missing or null value, undefined for anything else. */
function deviceLabelOf(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  return typeof value === "string" && DEVICE_LABEL.test(value) ? value : undefined;
}

/** A whole number id (identity.app_state_change) as text, null when missing, else undefined. */
function changeIdOf(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  return Number.isSafeInteger(value) && (value as number) >= 1 ? String(value) : undefined;
}

/** The record as public.action_record takes it, or the refusal; the same rules as its CHECKs. */
export function checkActionRecord(input: unknown): ActionRecordResult {
  const read = readInput(input);
  if (read === undefined) return REFUSED;
  const actorKind = read.get("actorKind");
  const action = read.get("action");
  const subjectKind = read.get("subjectKind");
  const role = read.get("actorRole") ?? null;
  const job = read.get("systemJob") ?? null;
  const [actorId, requestId, sessionId] = (["actorId", "requestId", "sessionId"] as const).map(
    (key) => idOf(read.get(key)),
  );
  // The change of the application state alone is a whole number; any other subject a UUID.
  const deviceLabel = deviceLabelOf(read.get("deviceLabel"));
  const subjectId =
    subjectKind === "app_state_change"
      ? changeIdOf(read.get("subjectId"))
      : idOf(read.get("subjectId"));
  if (
    actorId === undefined ||
    subjectId === undefined ||
    requestId === undefined ||
    sessionId === undefined ||
    deviceLabel === undefined
  ) {
    return REFUSED;
  }
  if (!oneOf(ACTION_RECORD_ACTIONS, action) || !oneOf(ACTION_RECORD_SUBJECT_KINDS, subjectKind)) {
    return REFUSED;
  }
  if ((subjectKind === "none") !== (subjectId === null)) return REFUSED;
  const isJob = (ACTION_RECORD_JOB_ACTIONS as readonly string[]).includes(action);
  if (actorKind === "account") {
    if (actorId === null || !oneOf(ACTION_RECORD_ACTOR_ROLES, role) || job !== null) return REFUSED;
    if (requestId === null || isJob) return REFUSED;
    const isSession = (ACTION_RECORD_SESSION_ACTIONS as readonly string[]).includes(action);
    if (isSession && sessionId === null) return REFUSED;
    // action_record_teaching: a teacher, on an assignment or a work.
    if (
      (ACTION_RECORD_TEACHING_ACTIONS as readonly string[]).includes(action) &&
      (role !== "teacher" || !oneOf(ACTION_RECORD_TEACHING_SUBJECT_KINDS, subjectKind))
    ) {
      return REFUSED;
    }
  } else if (actorKind === "system") {
    if (actorId !== null || role !== null || !oneOf(ACTION_RECORD_SYSTEM_JOBS, job)) return REFUSED;
    if (sessionId !== null || deviceLabel !== null || !isJob) return REFUSED;
  } else {
    return REFUSED;
  }
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      actorKind,
      actorId,
      actorRole: actorKind === "account" ? (role as ActionRecordRole) : null,
      systemJob: actorKind === "system" ? (job as ActionRecordJob) : null,
      action,
      subjectKind,
      subjectId,
      requestId,
      sessionId,
      deviceLabel,
    }),
  });
}

export type ActionRecorderOptions = { readonly store: ActionRecordStore };

/**
 * KONZ-PREGLED-VIDLJIV-SRV: the longest wait of one append for the one before
 * it. The driver ends a query after APP_QUERY_TIMEOUT_MS (20 s), so a real
 * append is over before this; the bound keeps a store that never answers
 * from holding every later record.
 */
export const ACTION_RECORD_QUEUE_WAIT_MS = 25_000;

/**
 * The longest wait of the shutdown for the rows still in the queue, well
 * inside SHUTDOWN_GRACE_MS (8 s), so the databases still close after it.
 */
export const ACTION_RECORD_DRAIN_MS = 5_000;

/** A recorder whose queue the shutdown empties before the databases close. */
export type DrainableActionRecorder = ActionRecorder & {
  /**
   * Resolves once every row recorded so far, and every row recorded while it
   * waits, is appended or given up, or after `withinMs`; it never rejects.
   */
  readonly drain: (withinMs?: number) => Promise<void>;
  /**
   * KONZ-UREDJAJ-TRAJNI-SRV: work that records once it is done (the read of
   * the session's device label before its rows). The drain waits for it as
   * for the queue, so its rows are queued before the databases close.
   */
  readonly hold: (work: PromiseLike<unknown>) => void;
};

/** One append, given up for the queue (not cancelled) after `ms`. */
function appendWithin(store: ActionRecordStore, row: ActionRecordRow, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
    void Promise.resolve()
      .then(() => store.append(row))
      .catch(() => undefined)
      .finally(() => {
        clearTimeout(timer);
        resolve();
      });
  });
}

/**
 * Checks a record and appends it without waiting; it never throws. The
 * appends of one recorder run one after another, in the order of the calls:
 * every insert waits on the one head row of the chain anyway, so a read that
 * records many rows at once (one per account it showed) holds one connection
 * of the logs pool, not one per row. The wait bound of a row starts when the
 * append before it starts, never at the call, so a long queue still sends one
 * append at a time.
 */
export function createActionRecorder({ store }: ActionRecorderOptions): DrainableActionRecorder {
  let tail: Promise<void> = Promise.resolve();
  const held = new Set<Promise<void>>();
  const hold = (work: PromiseLike<unknown>): void => {
    const settled = Promise.resolve(work).then(
      () => undefined,
      () => undefined,
    );
    held.add(settled);
    void settled.then(() => held.delete(settled));
  };
  const record: ActionRecorder = (input) => {
    let checked: ActionRecordResult;
    try {
      checked = checkActionRecord(input);
    } catch {
      return REFUSED;
    }
    if (!checked.ok) return checked;
    const row = checked.value;
    tail = tail.then(() => appendWithin(store, row, ACTION_RECORD_QUEUE_WAIT_MS));
    return checked;
  };
  const drain = async (withinMs: number = ACTION_RECORD_DRAIN_MS): Promise<void> => {
    let expired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        expired = true;
        resolve();
      }, withinMs);
      timer.unref();
    });
    try {
      // A row recorded while the queue empties joins the same wait, and so
      // does the held work that records it.
      for (let seen: Promise<void> | undefined; !expired && (held.size > 0 || seen !== tail);) {
        seen = tail;
        await Promise.race([Promise.all([seen, ...held]), deadline]);
      }
    } finally {
      clearTimeout(timer);
    }
  };
  return Object.assign(record, { drain, hold });
}

const INSERT =
  "INSERT INTO public.action_record (actor_kind, actor_id, actor_role, system_job, action, " +
  "subject_kind, subject_id, request_id, session_id, device_label) " +
  "VALUES ($1, $2::uuid, $3, $4, $5, $6, $7, $8::uuid, $9::uuid, $10::uuid)";

/** The store over the logs database port (ductus_logs_writer), as the log service's. */
export function actionRecordStoreFor(logs: {
  readonly query: (text: string, values: unknown[]) => unknown;
}): ActionRecordStore {
  return {
    append: (row) =>
      logs.query(INSERT, [
        row.actorKind,
        row.actorId,
        row.actorRole,
        row.systemJob,
        row.action,
        row.subjectKind,
        row.subjectId,
        row.requestId,
        row.sessionId,
        row.deviceLabel,
      ]),
  };
}

/** The recorder of the server: the store over the logs database, as trafficLogFor. */
export function actionRecorderFor(logs: {
  readonly query: (text: string, values: unknown[]) => unknown;
}): DrainableActionRecorder {
  return createActionRecorder({ store: actionRecordStoreFor(logs) });
}
