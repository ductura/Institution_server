// The consultation records of one work and their additions (SRV-1105,
// Ductus#2051; N-12, D-47, PO-22). Who asks comes only from the session token
// bound into withActor; the three functions of collaboration decide access
// with the relation of the comments (the teacher of the assignment or the
// student who owns the work), answer for another's work as for a missing one
// (ZD403, C-23) and check the revision against the same work. Nothing here
// updates or deletes: a record and an addition are only added. Since
// SRV-ED-ZAPISNIK-POTVRDA (D17) the student who owns the work answers a record
// once (confirmed, or objected with a text); a second answer is ZD409.
// The work is first named by the reference of the request (../work-ref).
import type { WithActor } from "../index.ts";
import { withWork, WorkRefMalformed } from "../work-ref/index.ts";

export type Addition = {
  readonly id: string;
  readonly text: string;
  /** A whole UTC minute (D-24). */
  readonly createdAt: string;
};
export type ConfirmationState = "confirmed" | "objected";
/** The owning student's answer to a record (D17); never who answered. */
export type Confirmation = {
  readonly state: ConfirmationState;
  /** The text of an objection; null for a confirmation. */
  readonly objection: string | null;
  /** A whole UTC minute (D-24). */
  readonly answeredAt: string;
};
export type ConfirmationInput = {
  readonly state: ConfirmationState;
  /** Required for an objection, absent for a confirmation (the database refuses otherwise). */
  readonly objection?: string | null;
};
export type ConsultationRecord = {
  readonly id: string;
  /** YYYY-MM-DD. */
  readonly heldOn: string;
  readonly revision: number;
  readonly topic: string;
  readonly agreement: string;
  readonly additions: readonly Addition[];
  /** F4 wave 2 #2: the whole UTC minute the meeting was held (D-24); null when none was given. */
  readonly heldAt: string | null;
  /** SRV-ED-ZAPISNIK-POTVRDA: the answer of the owning student; null while there is none. */
  readonly confirmation: Confirmation | null;
};
export type RecordInput = {
  readonly heldOn: string;
  readonly revision: number;
  readonly topic: string;
  readonly agreement: string;
  /** An ISO instant; the database keeps its whole minute. Absent or null: no time. */
  readonly heldAt?: string | null;
};
type Refusal = {
  readonly status: "unauthenticated" | "not_found" | "invalid_input" | "conflict";
};
export type ListAnswer =
  | { readonly status: "ok"; readonly records: readonly ConsultationRecord[] }
  | Refusal
  | { readonly status: "unavailable" };
export type CreateAnswer =
  | { readonly status: "ok"; readonly record: ConsultationRecord }
  | Refusal
  | { readonly status: "unavailable" };
export type AddAnswer =
  | { readonly status: "ok"; readonly addition: Addition }
  | Refusal
  | { readonly status: "unavailable" };

export type AnswerAnswer =
  | { readonly status: "ok"; readonly confirmation: Confirmation }
  | Refusal
  | { readonly status: "unavailable" };

export type ConsultationRecords = {
  list(token: string, documentId: string): Promise<ListAnswer>;
  /** ARH-S9b: with a requestKey a repeat writes nothing and answers with the first record. */
  create(
    token: string,
    documentId: string,
    input: RecordInput,
    requestKey?: string,
  ): Promise<CreateAnswer>;
  addAddition(
    token: string,
    documentId: string,
    recordId: string,
    text: string,
    requestKey?: string,
  ): Promise<AddAnswer>;
  answer(
    token: string,
    documentId: string,
    recordId: string,
    input: ConfirmationInput,
  ): Promise<AnswerAnswer>;
};

type Row = Record<string, unknown>;

const LIST = `SELECT record_id AS "recordId", to_char(held_on, 'YYYY-MM-DD') AS "heldOn",
    revision::text AS revision, topic, agreement, addition_id AS "additionId",
    addition_body AS "additionBody", addition_minute AS "additionMinute",
    held_at AS "heldAt"
  FROM collaboration.list_consultation_records($1)`;
// F4 wave 2 #2: the second version takes the time of the meeting (null for
// none) and refuses a time ahead of now or far from the day with ZD422.
const CREATE =
  "SELECT collaboration.create_consultation_record_v2($1, $2::date, $3::bigint, $4, $5, $6::timestamptz) AS id";
const ADD = `SELECT addition_id AS id, addition_minute AS "createdAt"
  FROM collaboration.add_consultation_addition($1, $2::uuid, $3)`;
// ARH-S9b: the same two writes under a request key.
const CREATE_WITH_KEY =
  "SELECT collaboration.create_consultation_record_with_key($1, $7::uuid, $2::date, $3::bigint, $4, $5, $6::timestamptz) AS id";
const ADD_WITH_KEY = `SELECT addition_id AS id, addition_minute AS "createdAt"
  FROM collaboration.add_consultation_addition_with_key($1, $4::uuid, $2::uuid, $3)`;

// SRV-ED-ZAPISNIK-POTVRDA: the answers, read in the same transaction as the list.
const CONFIRMATIONS = `SELECT record_id AS "recordId", state, objection, answered_minute AS "answeredAt"
  FROM collaboration.list_consultation_confirmations($1)`;
const ANSWER = `SELECT answered_minute AS "answeredAt"
  FROM collaboration.answer_consultation_record($1, $2::uuid, $3, $4)`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const REVISION = /^[1-9][0-9]{0,15}$/u;
const REFUSALS = new Map<string, Refusal["status"]>([
  ["ZD401", "unauthenticated"],
  ["ZD403", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid_input"],
]);

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function refusalOf(thrown: unknown): Refusal | { readonly status: "unavailable" } | null {
  if (thrown instanceof WorkRefMalformed) return { status: "unavailable" };
  const code = codeOf(thrown);
  const status = typeof code === "string" ? REFUSALS.get(code) : undefined;
  return status === undefined ? null : { status };
}

/** Neither write has a conflict of its own: a key with other content is the 422 of the contract. */
function writeRefusalOf(thrown: unknown): ReturnType<typeof refusalOf> {
  const refusal = refusalOf(thrown);
  return refusal?.status === "conflict" ? { status: "invalid_input" } : refusal;
}

/** A date that exists in the calendar, as YYYY-MM-DD. */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = DATE.exec(value);
  if (match === null) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    year >= 1 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/** An ISO UTC instant to the minute, second or millisecond (the contract's heldAt). */
const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?Z$/u;

/**
 * The whole UTC minute of an ISO instant, as the database keeps it
 * (date_trunc('minute', ..., 'UTC')): null for no time, undefined for a value
 * that is not a real instant (a 13th month, a 61st second).
 */
export function heldAtMinute(value: string | null | undefined): string | null | undefined {
  if (value === null || value === undefined) return null;
  const match = INSTANT.exec(value);
  if (match === null || !isCalendarDate(value.slice(0, 10))) return undefined;
  const [hour, minute, second] = [Number(match[4]), Number(match[5]), Number(match[6] ?? 0)];
  if (hour > 23 || minute > 59 || second > 59) return undefined;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return undefined;
  return new Date(Math.floor(time / 60_000) * 60_000).toISOString();
}

function minuteOf(value: unknown): string | null {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) return null;
  return value.getTime() % 60_000 === 0 ? value.toISOString() : null;
}

/** The rows of the list, grouped by record in the order the function gives them, or null if any is not what it returns. */
export function recordsOf(rows: readonly Row[]): ConsultationRecord[] | null {
  const records: { -readonly [K in keyof ConsultationRecord]: ConsultationRecord[K] }[] = [];
  const additions = new Map<string, Addition[]>();
  for (const row of rows) {
    const { recordId, heldOn, revision, topic, agreement } = row;
    const heldAt = row.heldAt === null || row.heldAt === undefined ? null : minuteOf(row.heldAt);
    if (
      typeof recordId !== "string" ||
      !UUID.test(recordId) ||
      !isCalendarDate(heldOn) ||
      typeof revision !== "string" ||
      !REVISION.test(revision) ||
      !Number.isSafeInteger(Number(revision)) ||
      typeof topic !== "string" ||
      typeof agreement !== "string" ||
      (heldAt === null && row.heldAt !== null && row.heldAt !== undefined)
    ) {
      return null;
    }
    let list = additions.get(recordId);
    if (list === undefined) {
      list = [];
      additions.set(recordId, list);
      records.push({
        id: recordId,
        heldOn,
        revision: Number(revision),
        topic,
        agreement,
        additions: list,
        heldAt,
        confirmation: null,
      });
    }
    if (row.additionId !== null) {
      const createdAt = minuteOf(row.additionMinute);
      if (
        typeof row.additionId !== "string" ||
        !UUID.test(row.additionId) ||
        typeof row.additionBody !== "string" ||
        createdAt === null
      ) {
        return null;
      }
      list.push({ id: row.additionId, text: row.additionBody, createdAt });
    }
  }
  return records;
}

/**
 * The records with the answers set on them, or null if an answer row is not
 * what the function returns or names a record that is not in the list.
 */
export function withConfirmations(
  records: readonly ConsultationRecord[],
  rows: readonly Row[],
): ConsultationRecord[] | null {
  const answers = new Map<string, Confirmation>();
  for (const row of rows) {
    const { recordId, state, objection } = row;
    const answeredAt = minuteOf(row.answeredAt);
    if (
      typeof recordId !== "string" ||
      answers.has(recordId) ||
      (state !== "confirmed" && state !== "objected") ||
      (state === "confirmed" ? objection !== null : typeof objection !== "string") ||
      answeredAt === null
    ) {
      return null;
    }
    answers.set(recordId, { state, objection: objection as string | null, answeredAt });
  }
  const answered = records.map((record) => ({
    ...record,
    confirmation: answers.get(record.id) ?? null,
  }));
  const known = new Set(records.map((record) => record.id));
  return [...answers.keys()].every((id) => known.has(id)) ? answered : null;
}

export function createConsultationRecords(withActor: WithActor): ConsultationRecords {
  return {
    async list(token, documentId) {
      try {
        // The answers first: under READ COMMITTED each statement has its own
        // snapshot, and a record is never deleted, so every record an answer
        // names is still in the list read after it. A record made between the
        // two reads only shows without its answer, never as an unknown one.
        const [answers, list] = await withWork(withActor, token, documentId, async (tx, work) => [
          (await tx.query<Row>(CONFIRMATIONS, [work.id])).rows,
          (await tx.query<Row>(LIST, [work.id])).rows,
        ]);
        const plain = recordsOf(list);
        const records = plain === null ? null : withConfirmations(plain, answers);
        return records === null ? { status: "unavailable" } : { status: "ok", records };
      } catch (error) {
        const refusal = refusalOf(error);
        if (refusal === null) throw error;
        return refusal;
      }
    },
    async create(token, documentId, input, requestKey) {
      if (
        !isCalendarDate(input.heldOn) ||
        !Number.isSafeInteger(input.revision) ||
        input.revision < 1
      ) {
        return { status: "invalid_input" };
      }
      const heldAt = heldAtMinute(input.heldAt);
      if (heldAt === undefined) return { status: "invalid_input" };
      try {
        const { rows } = await withWork(withActor, token, documentId, (tx, work) => {
          const values = [
            work.id,
            input.heldOn,
            input.revision,
            input.topic,
            input.agreement,
            input.heldAt ?? null,
          ];
          return requestKey === undefined
            ? tx.query<Row>(CREATE, values)
            : tx.query<Row>(CREATE_WITH_KEY, [...values, requestKey]);
        });
        const id = rows.length === 1 ? rows[0]?.id : undefined;
        if (typeof id !== "string" || !UUID.test(id)) return { status: "unavailable" };
        const { heldOn, revision, topic, agreement } = input;
        return {
          status: "ok",
          record: {
            id,
            heldOn,
            revision,
            topic,
            agreement,
            additions: [],
            heldAt,
            confirmation: null,
          },
        };
      } catch (error) {
        const refusal = writeRefusalOf(error);
        if (refusal === null) throw error;
        return refusal;
      }
    },
    async addAddition(token, documentId, recordId, text, requestKey) {
      try {
        const { rows } = await withWork(withActor, token, documentId, (tx, work) =>
          requestKey === undefined
            ? tx.query<Row>(ADD, [work.id, recordId, text])
            : tx.query<Row>(ADD_WITH_KEY, [work.id, recordId, text, requestKey]),
        );
        const row = rows.length === 1 ? rows[0] : undefined;
        const createdAt = minuteOf(row?.createdAt);
        if (typeof row?.id !== "string" || !UUID.test(row.id) || createdAt === null) {
          return { status: "unavailable" };
        }
        return { status: "ok", addition: { id: row.id, text, createdAt } };
      } catch (error) {
        const refusal = writeRefusalOf(error);
        if (refusal === null) throw error;
        return refusal;
      }
    },
    async answer(token, documentId, recordId, input) {
      const objection = input.objection ?? null;
      try {
        const { rows } = await withWork(withActor, token, documentId, (tx, work) =>
          tx.query<Row>(ANSWER, [work.id, recordId, input.state, objection]),
        );
        const answeredAt = rows.length === 1 ? minuteOf(rows[0]?.answeredAt) : null;
        if (answeredAt === null) return { status: "unavailable" };
        return { status: "ok", confirmation: { state: input.state, objection, answeredAt } };
      } catch (error) {
        const refusal = refusalOf(error);
        if (refusal === null) throw error;
        return refusal;
      }
    },
  };
}
