// The port of requests for a longer deadline (STU-PRODUZENJE-ZAHTJEV; migration
// 20261223010000): a student of an assignment asks its teacher for a longer deadline with a
// reason from the closed list of N-13 and a short note, and reads the own requests; the teacher of
// the assignment lists them and approves (the extension is made in the same transaction) or
// declines. Every write goes through an RPC, never the table, and the student, the teacher and
// the institution come only from the session.
//
// The input is checked here before the database checks it again. Refusals are outcomes, never
// thrown: ZD401 unauthorized, ZD403 not_found (one answer for every refusal, C-23), ZD409
// conflict (an open request exists, or the request is no longer pending), ZD410 not_open (the
// deadline that holds has passed or there is none), ZD422 invalid_input. Anything else is thrown.
import type { WithActor } from "../index.ts";
import { isRequestText } from "../deadline-requests/index.ts";

const STATES = ["pending", "approved", "declined", "withdrawn"] as const;
const REASONS = ["justified", "technical", "agreement"] as const;

export type ExtensionRequestState = (typeof STATES)[number];

/** What the student sees of an own request. */
export type OwnExtensionRequest = {
  readonly id: string;
  readonly reasonId: string | null;
  readonly note: string;
  readonly proposedAt: string;
  readonly state: ExtensionRequestState;
  readonly response: string | null;
  readonly createdAt: string;
  readonly decidedAt: string | null;
};

/** What the teacher of the assignment sees of a request. */
export type ExtensionRequest = OwnExtensionRequest & {
  readonly studentId: string;
  readonly decidedBy: string | null;
  readonly extensionId: string | null;
};

export type ExtensionRequestInput = {
  readonly assignmentId: string;
  readonly reasonId: string;
  readonly note: string;
  /** An instant as Date.toISOString writes it. */
  readonly proposedAt: string;
};

export type ExtensionRequestDecisionInput = {
  readonly assignmentId: string;
  readonly requestId: string;
  readonly decision: "approve" | "decline";
  /** For approve only (null: the student's reason); null for decline. */
  readonly reasonId: string | null;
  readonly response: string | null;
};

type Refusal = { readonly status: "unauthorized" | "not_found" };
type Conflict = { readonly status: "conflict" };
type NotOpen = { readonly status: "not_open" };
type Invalid = { readonly status: "invalid_input" };
export type ExtensionRequestCreate =
  | { readonly status: "created"; readonly request: OwnExtensionRequest }
  | Refusal
  | Conflict
  | NotOpen
  | Invalid;
export type ExtensionRequestDecision =
  { readonly status: "decided"; readonly request: ExtensionRequest } | Refusal | Conflict | Invalid;
export type OwnExtensionRequestList =
  { readonly status: "read"; readonly requests: OwnExtensionRequest[] } | Refusal;
export type ExtensionRequestList =
  { readonly status: "read"; readonly requests: ExtensionRequest[] } | Refusal;

export type ExtensionRequests = ReturnType<typeof createExtensionRequests>;

const OWN_FIELDS =
  'id, reason_id AS "reasonId", note, proposed_at AS "proposedAt", state, response, ' +
  'created_at AS "createdAt", decided_at AS "decidedAt"';
const FIELDS =
  'id, student_id AS "studentId", reason_id AS "reasonId", note, proposed_at AS "proposedAt", state, ' +
  'response, decided_by AS "decidedBy", created_at AS "createdAt", decided_at AS "decidedAt", ' +
  'extension_id AS "extensionId"';
const ASK_SQL = `SELECT ${OWN_FIELDS}
  FROM institution.request_deadline_extension($1::uuid, $2::text, $3::text, $4::timestamptz)`;
const OWN_SQL = `SELECT ${OWN_FIELDS} FROM institution.student_deadline_extension_requests($1::uuid)`;
const LIST_SQL = `SELECT ${FIELDS} FROM institution.deadline_extension_requests($1::uuid)`;
const DECIDE_SQL = `SELECT ${FIELDS}
  FROM institution.decide_deadline_extension_request($1::uuid, $2::uuid, $3::text, $4::text, $5::text)`;

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

type Row = Record<string, unknown>;

const isId = (value: unknown): value is string =>
  typeof value === "string" && LOWER_UUID.test(value);
const oneOf =
  <T extends string>(values: readonly T[]) =>
  (value: unknown): value is T =>
    (values as readonly unknown[]).includes(value);
const isState = oneOf(STATES);
const isReason = oneOf(REASONS);

/** A finite instant written by Date.toISOString, or undefined. */
function instantInput(value: unknown): string | undefined {
  if (typeof value !== "string" || !INSTANT.test(value)) return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value ? value : undefined;
}

function instantOf(value: unknown): string {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new Error("invalid extension request timestamp");
  }
  return value.toISOString();
}
const maybeInstant = (value: unknown) => (value === null ? null : instantOf(value));
const textOrNull = (value: unknown): string | null => {
  if (value !== null && typeof value !== "string") throw new Error("invalid extension request row");
  return value;
};

function ownOf(row: Row): OwnExtensionRequest {
  if (
    !isId(row.id) ||
    !isState(row.state) ||
    typeof row.note !== "string" ||
    (row.reasonId !== null && !isReason(row.reasonId))
  ) {
    throw new Error("invalid extension request row");
  }
  return {
    id: row.id,
    reasonId: row.reasonId,
    note: row.note,
    proposedAt: instantOf(row.proposedAt),
    state: row.state,
    response: textOrNull(row.response),
    createdAt: instantOf(row.createdAt),
    decidedAt: maybeInstant(row.decidedAt),
  };
}

function teacherOf(row: Row): ExtensionRequest {
  const own = ownOf(row);
  if (
    !isId(row.studentId) ||
    (row.decidedBy !== null && !isId(row.decidedBy)) ||
    (row.extensionId !== null && !isId(row.extensionId))
  ) {
    throw new Error("invalid extension request row");
  }
  return {
    ...own,
    studentId: row.studentId,
    decidedBy: row.decidedBy,
    extensionId: row.extensionId,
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
function outcomeOf(error: unknown): Refusal | Conflict | NotOpen | Invalid | undefined {
  const code = codeOf(error);
  if (code === "ZD401") return { status: "unauthorized" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD409") return { status: "conflict" };
  if (code === "ZD410") return { status: "not_open" };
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

export function createExtensionRequests(withActor: WithActor) {
  /** Exactly one row of the RPC, confirmed inside the transaction (else it rolls back). */
  const one = <T>(rows: Row[], map: (row: Row) => T): T => {
    if (rows.length !== 1 || rows[0] === undefined)
      throw new Error("unconfirmed extension request");
    return map(rows[0]);
  };

  return {
    /** The student asks for a longer deadline. */
    async ask(token: string, input: ExtensionRequestInput): Promise<ExtensionRequestCreate> {
      const proposedAt = instantInput(input.proposedAt);
      if (!isId(input.assignmentId)) return { status: "not_found" };
      if (!isReason(input.reasonId) || proposedAt === undefined || !isRequestText(input.note)) {
        return { status: "invalid_input" };
      }
      const reasonId = input.reasonId;
      return attempt<ExtensionRequestCreate, ExtensionRequestCreate>(
        () =>
          withActor(token, async (tx) => {
            const { rows } = await tx.query<Row>(ASK_SQL, [
              input.assignmentId,
              reasonId,
              input.note,
              proposedAt,
            ]);
            const request = one(rows, ownOf);
            if (request.state !== "pending" || request.reasonId !== reasonId) {
              throw new Error("unconfirmed extension request");
            }
            return { status: "created", request };
          }),
        [...READ, "conflict", "not_open", "invalid_input"],
      );
    },
    /** The caller's own requests on an assignment, oldest first. */
    async listOwn(token: string, assignmentId: string): Promise<OwnExtensionRequestList> {
      if (!isId(assignmentId)) return { status: "not_found" };
      return attempt<OwnExtensionRequestList, OwnExtensionRequestList>(
        () =>
          withActor(token, async (tx) => {
            const { rows } = await tx.query<Row>(OWN_SQL, [assignmentId]);
            return { status: "read", requests: rows.map(ownOf) };
          }),
        READ,
      );
    },
    /** The requests of an assignment, oldest first, for its teacher. */
    async list(token: string, assignmentId: string): Promise<ExtensionRequestList> {
      if (!isId(assignmentId)) return { status: "not_found" };
      return attempt<ExtensionRequestList, ExtensionRequestList>(
        () =>
          withActor(token, async (tx) => {
            const { rows } = await tx.query<Row>(LIST_SQL, [assignmentId]);
            return { status: "read", requests: rows.map(teacherOf) };
          }),
        READ,
      );
    },
    /** The teacher approves or declines a pending request. */
    async decide(
      token: string,
      input: ExtensionRequestDecisionInput,
    ): Promise<ExtensionRequestDecision> {
      if (!isId(input.assignmentId) || !isId(input.requestId)) return { status: "not_found" };
      if (
        (input.decision === "approve" && input.reasonId !== null && !isReason(input.reasonId)) ||
        (input.decision === "decline" && input.reasonId !== null) ||
        (input.decision !== "approve" && input.decision !== "decline") ||
        (input.response !== null && !isRequestText(input.response))
      ) {
        return { status: "invalid_input" };
      }
      const state = input.decision === "approve" ? "approved" : "declined";
      return attempt<ExtensionRequestDecision, ExtensionRequestDecision>(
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
              (state === "approved") !== (request.extensionId !== null)
            ) {
              throw new Error("unconfirmed extension request decision");
            }
            return { status: "decided", request };
          }),
        [...READ, "conflict", "invalid_input"],
      );
    },
  };
}
