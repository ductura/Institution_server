// SRV-PREDANO-8 (LAB-EDITOR c.7667436658 item 4, NAST-1; Ductus#2074): the database
// port of the teacher's confirmation of a consultation record and of the confirmed
// minutes (migration 20261224010000). Each call is one withActor transaction over one
// function of schema collaboration; the functions decide who may (a teacher of the
// work, C-23). The answer is a closed status, never a database message or SQLSTATE:
// ZD401 is unauthenticated, ZD403 not_found (one answer for "not yours", "not there",
// "not confirmed yet" and "no relation"), ZD409 conflict, ZD422 invalid_input, anything
// else is thrown. A row of an unexpected shape is unavailable. Nothing here writes the
// record, its additions, its tasks or the student's answer.
// The work is first named by the reference of the request (../work-ref).
import type { WithActor } from "../index.ts";
import { withWork, WorkRefMalformed } from "../work-ref/index.ts";

/** A whole UTC minute (D-24). */
export type Minute = string;
export type ConfirmationResult = {
  readonly confirmedAt: Minute;
  readonly additionCount: number;
  readonly taskCount: number;
};
export type ListedConfirmation = ConfirmationResult & { readonly recordId: string };
export type TaskKind = "agreement" | "student_task" | "teacher_task" | "open_question";
/** The confirmed copy, as the function keeps it (shape-checked here, schema-checked by the route). */
export type MinutesCopy = {
  readonly heldOn: string;
  readonly heldAt: Minute | null;
  readonly revision: number;
  readonly topic: string;
  readonly agreement: string;
  readonly additions: readonly { readonly text: string; readonly createdAt: Minute }[];
  readonly tasks: readonly {
    readonly text: string;
    readonly kind: TaskKind | null;
    readonly dueOn: string | null;
  }[];
};
export type StudentAnswer = {
  readonly state: "confirmed" | "objected";
  readonly objection: string | null;
  readonly answeredAt: Minute;
};
export type ConfirmedMinutes = {
  readonly copy: MinutesCopy;
  readonly confirmedAt: Minute;
  readonly answer: StudentAnswer | null;
};

type Refusal = {
  readonly status: "unauthenticated" | "not_found" | "conflict" | "invalid_input" | "unavailable";
};
export type ConfirmAnswer = ({ readonly status: "ok" } & ConfirmationResult) | Refusal;
export type ListConfirmationsAnswer =
  { readonly status: "ok"; readonly confirmations: readonly ListedConfirmation[] } | Refusal;
export type MinutesAnswer = ({ readonly status: "ok" } & ConfirmedMinutes) | Refusal;

export type ConsultationMinutes = {
  confirm(token: string, documentId: string, recordId: string): Promise<ConfirmAnswer>;
  listConfirmations(token: string, documentId: string): Promise<ListConfirmationsAnswer>;
  minutes(token: string, documentId: string, recordId: string): Promise<MinutesAnswer>;
};

type Row = Record<string, unknown>;

const SQL = {
  confirm: `SELECT confirmed_minute AS "confirmedAt", addition_count AS "additionCount",
    task_count AS "taskCount" FROM collaboration.confirm_consultation_record($1, $2::uuid)`,
  list: `SELECT record_id AS "recordId", confirmed_minute AS "confirmedAt",
    addition_count AS "additionCount", task_count AS "taskCount"
    FROM collaboration.list_consultation_teacher_confirmations($1)`,
  minutes: `SELECT minutes, confirmed_minute AS "confirmedAt", answer_state AS "answerState",
    answer_objection AS "answerObjection", answered_minute AS "answeredAt"
    FROM collaboration.consultation_minutes($1, $2::uuid)`,
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const MINUTE_TEXT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/u;
const KINDS: ReadonlySet<unknown> = new Set([
  "agreement",
  "student_task",
  "teacher_task",
  "open_question",
]);
const REFUSALS = new Map<string, Refusal["status"]>([
  ["ZD401", "unauthenticated"],
  ["ZD403", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid_input"],
]);
const COPY_KEYS = ["heldOn", "heldAt", "revision", "topic", "agreement", "additions", "tasks"];
const UNAVAILABLE: Refusal = { status: "unavailable" };

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function refusalOf(thrown: unknown): Refusal | null {
  if (thrown instanceof WorkRefMalformed) return { status: "unavailable" };
  const code = codeOf(thrown);
  const status = typeof code === "string" ? REFUSALS.get(code) : undefined;
  return status === undefined ? null : { status };
}

function minuteOf(value: unknown): Minute | null {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) return null;
  return value.getTime() % 60_000 === 0 ? value.toISOString() : null;
}

function countOf(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** A plain object with exactly these keys: a copy with another key is not the shape the function builds. */
function isShape(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}

function confirmationOf(row: Row | undefined): ConfirmationResult | null {
  const confirmedAt = minuteOf(row?.confirmedAt);
  const additionCount = countOf(row?.additionCount);
  const taskCount = countOf(row?.taskCount);
  if (confirmedAt === null || additionCount === null || taskCount === null) return null;
  return { confirmedAt, additionCount, taskCount };
}

/** The copy jsonb of the function, or null if it is not exactly the shape the function builds. */
export function copyOf(value: unknown): MinutesCopy | null {
  if (!isShape(value, COPY_KEYS)) return null;
  const { heldOn, heldAt, revision, topic, agreement, additions, tasks } = value;
  if (
    typeof heldOn !== "string" ||
    !DAY.test(heldOn) ||
    !(heldAt === null || (typeof heldAt === "string" && MINUTE_TEXT.test(heldAt))) ||
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    typeof topic !== "string" ||
    typeof agreement !== "string" ||
    !Array.isArray(additions) ||
    !Array.isArray(tasks)
  ) {
    return null;
  }
  const keptAdditions: { text: string; createdAt: Minute }[] = [];
  for (const addition of additions as unknown[]) {
    if (
      !isShape(addition, ["text", "createdAt"]) ||
      typeof addition.text !== "string" ||
      typeof addition.createdAt !== "string" ||
      !MINUTE_TEXT.test(addition.createdAt)
    ) {
      return null;
    }
    keptAdditions.push({ text: addition.text, createdAt: addition.createdAt });
  }
  const keptTasks: { text: string; kind: TaskKind | null; dueOn: string | null }[] = [];
  for (const task of tasks as unknown[]) {
    if (
      !isShape(task, ["text", "kind", "dueOn"]) ||
      typeof task.text !== "string" ||
      !(task.kind === null || KINDS.has(task.kind)) ||
      !(task.dueOn === null || (typeof task.dueOn === "string" && DAY.test(task.dueOn)))
    ) {
      return null;
    }
    keptTasks.push({
      text: task.text,
      kind: task.kind as TaskKind | null,
      dueOn: task.dueOn as string | null,
    });
  }
  return {
    heldOn,
    heldAt: heldAt as Minute | null,
    revision,
    topic,
    agreement,
    additions: keptAdditions,
    tasks: keptTasks,
  };
}

function answerOf(row: Row): StudentAnswer | null | undefined {
  const { answerState, answerObjection } = row;
  if (answerState === null) {
    // No answer: nothing else of it may be there.
    return answerObjection === null && row.answeredAt === null ? null : undefined;
  }
  const answeredAt = minuteOf(row.answeredAt);
  if (
    (answerState !== "confirmed" && answerState !== "objected") ||
    (answerState === "confirmed"
      ? answerObjection !== null
      : typeof answerObjection !== "string") ||
    answeredAt === null
  ) {
    return undefined;
  }
  return { state: answerState, objection: answerObjection as string | null, answeredAt };
}

export function createConsultationMinutes(withActor: WithActor): ConsultationMinutes {
  async function run<T extends { readonly status: string }>(
    fn: () => Promise<T | Refusal>,
  ): Promise<T | Refusal> {
    try {
      return await fn();
    } catch (thrown) {
      const refusal = refusalOf(thrown);
      if (refusal === null) throw thrown;
      return refusal;
    }
  }

  return {
    confirm: (token, documentId, recordId) =>
      run<ConfirmAnswer>(async () => {
        const { rows } = await withWork(withActor, token, documentId, (tx, { id }) =>
          tx.query<Row>(SQL.confirm, [id, recordId]),
        );
        const made = rows.length === 1 ? confirmationOf(rows[0]) : null;
        return made === null ? UNAVAILABLE : { status: "ok", ...made };
      }) as Promise<ConfirmAnswer>,
    listConfirmations: (token, documentId) =>
      run<ListConfirmationsAnswer>(async () => {
        const { rows } = await withWork(withActor, token, documentId, (tx, { id }) =>
          tx.query<Row>(SQL.list, [id]),
        );
        const confirmations: ListedConfirmation[] = [];
        const seen = new Set<string>();
        for (const row of rows) {
          const made = confirmationOf(row);
          const { recordId } = row;
          if (made === null || typeof recordId !== "string" || !UUID.test(recordId)) {
            return UNAVAILABLE;
          }
          if (seen.has(recordId)) return UNAVAILABLE;
          seen.add(recordId);
          confirmations.push({ recordId, ...made });
        }
        return { status: "ok", confirmations };
      }) as Promise<ListConfirmationsAnswer>,
    minutes: (token, documentId, recordId) =>
      run<MinutesAnswer>(async () => {
        const { rows } = await withWork(withActor, token, documentId, (tx, { id }) =>
          tx.query<Row>(SQL.minutes, [id, recordId]),
        );
        const row = rows.length === 1 ? rows[0] : undefined;
        if (row === undefined) return UNAVAILABLE;
        const copy = copyOf(row.minutes);
        const confirmedAt = minuteOf(row.confirmedAt);
        const answer = answerOf(row);
        if (copy === null || confirmedAt === null || answer === undefined) return UNAVAILABLE;
        return { status: "ok", copy, confirmedAt, answer };
      }) as Promise<MinutesAnswer>,
  };
}
