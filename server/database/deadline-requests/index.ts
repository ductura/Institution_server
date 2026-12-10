// The port of deadline requests (NF-S-PRODULJ-SRV; migration 20261221830000): a student of an
// assignment asks its teacher for a longer deadline or a late submission and reads and withdraws
// the own requests; the teacher of the assignment lists them and approves or declines one. Every
// write goes through an RPC, never the table, and the student, the teacher and the institution
// come only from the session. An approval makes the extension or the exception with the existing
// command inside the same RPC, so it commits with the decision or not at all.
//
// The input is checked here before the database checks it again. Refusals are outcomes, never
// thrown: ZD401 unauthorized, ZD403 not_found (one answer for every refusal, C-23), ZD409
// conflict (a pending request of the kind already exists, or the request is no longer pending),
// ZD422 invalid_input. Anything else is thrown.
import type { WithActor } from "../index.ts";

const KINDS = ["extension", "late_exception"] as const;
const STATES = ["pending", "approved", "declined", "withdrawn"] as const;
const REASONS = ["justified", "technical", "agreement"] as const;
/** The longest reason or response, in characters after trimming. */
const TEXT_MAX = 500;

export type DeadlineRequestKind = (typeof KINDS)[number];
export type DeadlineRequestState = (typeof STATES)[number];

/** What the student sees of an own request. */
export type OwnDeadlineRequest = {
  readonly id: string;
  readonly kind: DeadlineRequestKind;
  readonly proposedAt: string;
  readonly reason: string;
  readonly state: DeadlineRequestState;
  readonly response: string | null;
  readonly createdAt: string;
  readonly decidedAt: string | null;
};

/** What the teacher of the assignment sees of a request. */
export type DeadlineRequest = {
  readonly id: string;
  readonly studentId: string;
  readonly kind: DeadlineRequestKind;
  readonly proposedAt: string;
  readonly reason: string;
  readonly state: DeadlineRequestState;
  readonly response: string | null;
  readonly decidedBy: string | null;
  readonly createdAt: string;
  readonly decidedAt: string | null;
  readonly recordId: string | null;
};

export type DeadlineRequestInput = {
  readonly assignmentId: string;
  readonly kind: string;
  /** An instant as Date.toISOString writes it. */
  readonly proposedAt: string;
  readonly reason: string;
};

export type DeadlineDecisionInput = {
  readonly assignmentId: string;
  readonly requestId: string;
  readonly decision: "approve" | "decline";
  /** For approve only; null for decline. */
  readonly reasonId: string | null;
  readonly response: string | null;
};

type Refusal = { readonly status: "unauthorized" | "not_found" };
type Conflict = { readonly status: "conflict" };
type Invalid = { readonly status: "invalid_input" };
export type DeadlineRequestCreate =
  | { readonly status: "created"; readonly request: OwnDeadlineRequest }
  | Refusal
  | Conflict
  | Invalid;
export type DeadlineRequestWithdraw =
  { readonly status: "withdrawn"; readonly request: OwnDeadlineRequest } | Refusal | Conflict;
export type DeadlineDecision =
  { readonly status: "decided"; readonly request: DeadlineRequest } | Refusal | Conflict | Invalid;
export type OwnDeadlineRequestList =
  { readonly status: "read"; readonly requests: OwnDeadlineRequest[] } | Refusal;
export type DeadlineRequestList =
  { readonly status: "read"; readonly requests: DeadlineRequest[] } | Refusal;

export type DeadlineRequests = ReturnType<typeof createDeadlineRequests>;

const OWN_FIELDS =
  'id, kind, proposed_at AS "proposedAt", reason, state, response, created_at AS "createdAt", ' +
  'decided_at AS "decidedAt"';
const FIELDS =
  'id, student_id AS "studentId", kind, proposed_at AS "proposedAt", reason, state, response, ' +
  'decided_by AS "decidedBy", created_at AS "createdAt", decided_at AS "decidedAt", record_id AS "recordId"';
const CREATE_SQL = `SELECT ${OWN_FIELDS}
  FROM institution.request_deadline_change($1::uuid, $2::text, $3::timestamptz, $4::text)`;
const OWN_SQL = `SELECT ${OWN_FIELDS} FROM institution.student_deadline_requests($1::uuid)`;
const WITHDRAW_SQL = `SELECT ${OWN_FIELDS} FROM institution.withdraw_deadline_request($1::uuid, $2::uuid)`;
const LIST_SQL = `SELECT ${FIELDS} FROM institution.deadline_requests($1::uuid)`;
const DECIDE_SQL = `SELECT ${FIELDS}
  FROM institution.decide_deadline_request($1::uuid, $2::uuid, $3::text, $4::text, $5::text)`;

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
/** A control character a reason may not hold: C0 but a tab or a line break, and DEL. */
const isControl = (code: number) =>
  (code < 0x20 && code !== 0x09 && code !== 0x0a) || code === 0x7f;

type Row = Record<string, unknown>;

const isId = (value: unknown): value is string =>
  typeof value === "string" && LOWER_UUID.test(value);
const oneOf =
  <T extends string>(values: readonly T[]) =>
  (value: unknown): value is T =>
    (values as readonly unknown[]).includes(value);
const isKind = oneOf(KINDS);
const isState = oneOf(STATES);
const isReason = oneOf(REASONS);

/** A finite instant written by Date.toISOString, or undefined. */
function instantInput(value: unknown): string | undefined {
  if (typeof value !== "string" || !INSTANT.test(value)) return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value ? value : undefined;
}

/** A reason or response of 1 to 500 characters once trimmed, without a control character. */
export function isRequestText(value: unknown): value is string {
  if (typeof value !== "string" || /\p{Cs}/u.test(value)) return false;
  for (let at = 0; at < value.length; at += 1) if (isControl(value.charCodeAt(at))) return false;
  const length = [...value.trim()].length;
  return length >= 1 && length <= TEXT_MAX;
}

function instantOf(value: unknown): string {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new Error("invalid deadline request timestamp");
  }
  return value.toISOString();
}
const maybeInstant = (value: unknown) => (value === null ? null : instantOf(value));
const textOrNull = (value: unknown): string | null => {
  if (value !== null && typeof value !== "string") throw new Error("invalid deadline request row");
  return value;
};

function ownOf(row: Row): OwnDeadlineRequest {
  if (!isId(row.id) || !isKind(row.kind) || !isState(row.state) || typeof row.reason !== "string") {
    throw new Error("invalid deadline request row");
  }
  return {
    id: row.id,
    kind: row.kind,
    proposedAt: instantOf(row.proposedAt),
    reason: row.reason,
    state: row.state,
    response: textOrNull(row.response),
    createdAt: instantOf(row.createdAt),
    decidedAt: maybeInstant(row.decidedAt),
  };
}

function teacherOf(row: Row): DeadlineRequest {
  const own = ownOf(row);
  if (
    !isId(row.studentId) ||
    (row.decidedBy !== null && !isId(row.decidedBy)) ||
    (row.recordId !== null && !isId(row.recordId))
  ) {
    throw new Error("invalid deadline request row");
  }
  return {
    id: own.id,
    studentId: row.studentId,
    kind: own.kind,
    proposedAt: own.proposedAt,
    reason: own.reason,
    state: own.state,
    response: own.response,
    decidedBy: row.decidedBy,
    createdAt: own.createdAt,
    decidedAt: own.decidedAt,
    recordId: row.recordId,
  };
}

function codeOf(error: unknown): unknown {
  try {
    return error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

/** The outcome of a refused RPC, or undefined for an error that is thrown on. */
function outcomeOf(error: unknown): Refusal | Conflict | Invalid | undefined {
  const code = codeOf(error);
  if (code === "ZD401") return { status: "unauthorized" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD409") return { status: "conflict" };
  if (code === "ZD422") return { status: "invalid_input" };
  return undefined;
}

/** Runs one RPC; a refusal it may give is an outcome, anything else is thrown. */
async function attempt<T, R extends { readonly status: string }>(
  run: () => Promise<T>,
  allowed: readonly R["status"][],
): Promise<T | R> {
  try {
    return await run();
  } catch (error) {
    const outcome = outcomeOf(error);
    if (outcome !== undefined && allowed.includes(outcome.status)) return outcome as R;
    throw error;
  }
}

const READ = ["unauthorized", "not_found"] as const;

export function createDeadlineRequests(withActor: WithActor) {
  /** Exactly one row of the RPC, confirmed inside the transaction (else it rolls back). */
  const one = <T>(rows: Row[], map: (row: Row) => T): T => {
    if (rows.length !== 1 || rows[0] === undefined) throw new Error("unconfirmed deadline request");
    return map(rows[0]);
  };

  return {
    /** The student asks for a longer deadline or a late submission. */
    async ask(token: string, input: DeadlineRequestInput): Promise<DeadlineRequestCreate> {
      const proposedAt = instantInput(input.proposedAt);
      if (!isId(input.assignmentId)) return { status: "not_found" };
      if (!isKind(input.kind) || proposedAt === undefined || !isRequestText(input.reason)) {
        return { status: "invalid_input" };
      }
      const kind = input.kind;
      return attempt<DeadlineRequestCreate, DeadlineRequestCreate>(
        () =>
          withActor(token, async (tx) => {
            const { rows } = await tx.query<Row>(CREATE_SQL, [
              input.assignmentId,
              kind,
              proposedAt,
              input.reason,
            ]);
            const request = one(rows, ownOf);
            if (request.kind !== kind || request.state !== "pending") {
              throw new Error("unconfirmed deadline request");
            }
            return { status: "created", request };
          }),
        [...READ, "conflict", "invalid_input"],
      );
    },
    /** The caller's own requests on an assignment, oldest first. */
    async listOwn(token: string, assignmentId: string): Promise<OwnDeadlineRequestList> {
      if (!isId(assignmentId)) return { status: "not_found" };
      return attempt<OwnDeadlineRequestList, OwnDeadlineRequestList>(
        () =>
          withActor(token, async (tx) => {
            const { rows } = await tx.query<Row>(OWN_SQL, [assignmentId]);
            return { status: "read", requests: rows.map(ownOf) };
          }),
        READ,
      );
    },
    /** The student withdraws an own pending request. */
    async withdraw(
      token: string,
      assignmentId: string,
      requestId: string,
    ): Promise<DeadlineRequestWithdraw> {
      if (!isId(assignmentId) || !isId(requestId)) return { status: "not_found" };
      return attempt<DeadlineRequestWithdraw, DeadlineRequestWithdraw>(
        () =>
          withActor(token, async (tx) => {
            const { rows } = await tx.query<Row>(WITHDRAW_SQL, [assignmentId, requestId]);
            const request = one(rows, ownOf);
            if (request.id !== requestId || request.state !== "withdrawn") {
              throw new Error("unconfirmed deadline request");
            }
            return { status: "withdrawn", request };
          }),
        [...READ, "conflict"],
      );
    },
    /** The requests of an assignment, oldest first, for its teacher. */
    async list(token: string, assignmentId: string): Promise<DeadlineRequestList> {
      if (!isId(assignmentId)) return { status: "not_found" };
      return attempt<DeadlineRequestList, DeadlineRequestList>(
        () =>
          withActor(token, async (tx) => {
            const { rows } = await tx.query<Row>(LIST_SQL, [assignmentId]);
            return { status: "read", requests: rows.map(teacherOf) };
          }),
        READ,
      );
    },
    /** The teacher approves or declines a pending request. */
    async decide(token: string, input: DeadlineDecisionInput): Promise<DeadlineDecision> {
      if (!isId(input.assignmentId) || !isId(input.requestId)) return { status: "not_found" };
      if (
        (input.decision === "approve" && !isReason(input.reasonId)) ||
        (input.decision === "decline" && input.reasonId !== null) ||
        (input.decision !== "approve" && input.decision !== "decline") ||
        (input.response !== null && !isRequestText(input.response))
      ) {
        return { status: "invalid_input" };
      }
      const state = input.decision === "approve" ? "approved" : "declined";
      return attempt<DeadlineDecision, DeadlineDecision>(
        () =>
          withActor(token, async (tx) => {
            const { rows } = await tx.query<Row>(DECIDE_SQL, [
              input.assignmentId,
              input.requestId,
              input.decision,
              input.reasonId,
              input.response,
            ]);
            const request = one(rows, teacherOf);
            if (
              request.id !== input.requestId ||
              request.state !== state ||
              (state === "approved") !== (request.recordId !== null)
            ) {
              throw new Error("unconfirmed deadline decision");
            }
            return { status: "decided", request };
          }),
        [...READ, "conflict", "invalid_input"],
      );
    },
  };
}
