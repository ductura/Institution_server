// NF-STUDENT-OBJASNJENJE (student-objasnjava-proces; migration 20261221960000):
// the port of a student's explanations of the events and checkpoints of a
// work. The student who owns the work adds an explanation that names one event
// by its id, with a context and an optional text; a later one replaces an
// earlier one only by naming it (supersedes), so the trail stays. The owner and
// a reader of the work (teacher of the course, of the seminar group, mentor)
// read the whole trail. An explanation is append-only evidence and never
// changes an event, the summary or the receipt. Every write goes through an
// RPC, never the table, and the student and institution come only from the
// session.
//
// The input is checked by the HTTP layer (server/domain/declaration) and again
// by the database. Refusals are outcomes, never thrown: ZD401 unauthorized,
// ZD403 not_found (one answer for every refusal, C-23), ZD409 conflict (the
// trail moved on, or a submission of the work stands), ZD422 invalid_input.
// Anything else is thrown.
//
// R-4: what the student explained is part of what they submitted, so while a
// submission stands nothing is added or replaced; one that was withdrawn or
// returned for revision no longer stands. The answer is the existing conflict:
// a new code beside it would break the contract of the route, and the student's
// page knows from the work itself that it is submitted.
//
// ZNAK-BILJESKA-IZVOZ-SRV: the notes beside a sign (event ids paste-sign/...)
// are the student's alone until the work is submitted; a reader gets the trail
// without them, and nothing tells them that one was left out.
import { isPasteSignEventId, parseEventExplanationBody } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const EVENT_ID = /^[a-z][a-z0-9_.:/-]{0,127}$/u;
const CONTEXTS: readonly string[] = [
  "own_notes",
  "dictated",
  "own_earlier_text",
  "moved_within_work",
  "other",
];
const TEXT_MAX = 1000;

export type EventExplanation = {
  readonly id: string;
  readonly eventId: string;
  readonly context: string;
  readonly text: string | null;
  readonly supersedes: string | null;
  readonly createdAt: string;
};

export type EventExplanationWorkInput = {
  readonly eventId: string;
  readonly context: string;
  readonly text: string | null;
  readonly supersedes: string | null;
};

type Refusal = { readonly status: "unauthorized" | "not_found" };
export type EventExplanationAdd =
  | { readonly status: "added"; readonly record: EventExplanation }
  | Refusal
  | { readonly status: "invalid_input" }
  | { readonly status: "conflict" };
export type EventExplanationList =
  { readonly status: "read"; readonly records: EventExplanation[] } | Refusal;

const FIELDS = 'id, event_id AS "eventId", context, text, supersedes, created_at AS "createdAt"';
const ADD_SQL = `SELECT ${FIELDS} FROM app.add_work_event_explanation($1::text, $2::text, $3::text, $4::text, $5::uuid)`;
// The caller's own work under RLS, and the submission state as a reader of the
// work sees it: no row (null) for anyone app.teacher_work_get does not know.
const AUDIENCE_SQL = `SELECT EXISTS (SELECT 1 FROM evidence.document d WHERE d.id = $1::text) AS own, (SELECT w.state FROM app.teacher_work_get($1::text) w) AS state`;
const NOT_SUBMITTED = "nije_predano";
const LIST_SQL = `SELECT ${FIELDS} FROM app.work_event_explanations($1::text) ORDER BY created_at, id`;

type Row = {
  id: unknown;
  eventId: unknown;
  context: unknown;
  text: unknown;
  supersedes: unknown;
  createdAt: unknown;
};

type Audience = { own: unknown; state: unknown };

const isId = (value: unknown): value is string =>
  typeof value === "string" && LOWER_UUID.test(value);
const isText = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  [...value].length <= TEXT_MAX &&
  /\S/u.test(value);

function recordOf(row: Row): EventExplanation {
  if (
    !isId(row.id) ||
    typeof row.eventId !== "string" ||
    !EVENT_ID.test(row.eventId) ||
    typeof row.context !== "string" ||
    !CONTEXTS.includes(row.context) ||
    (row.text !== null && !isText(row.text)) ||
    (row.supersedes !== null && !isId(row.supersedes)) ||
    !(row.createdAt instanceof Date) ||
    !Number.isFinite(row.createdAt.getTime())
  ) {
    throw new Error("invalid event explanation row");
  }
  return {
    id: row.id,
    eventId: row.eventId,
    context: row.context,
    text: row.text,
    supersedes: row.supersedes,
    createdAt: row.createdAt.toISOString(),
  };
}

function codeOf(error: unknown): unknown {
  try {
    return error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

function refusalOf(code: unknown): Refusal | undefined {
  if (code === "ZD401") return { status: "unauthorized" };
  if (code === "ZD403") return { status: "not_found" };
  return undefined;
}

export function createEventExplanations(withActor: WithActor) {
  return {
    /** The body of the POST as the declaration domain parses it, or null for 422. */
    parseBody(value: unknown): EventExplanationWorkInput | null {
      const parsed = parseEventExplanationBody(value);
      return parsed.ok ? parsed.input : null;
    },
    /**
     * The owner of the work (named by its document id) adds an explanation; a
     * reader of the work who is not its owner, and anyone else, is not_found.
     * The stored row is confirmed inside the transaction, so an answer that is
     * not this explanation rolls the write back.
     */
    async addToWork(
      token: string,
      documentId: string,
      input: EventExplanationWorkInput,
    ): Promise<EventExplanationAdd> {
      try {
        return await withWork(
          withActor,
          token,
          documentId,
          async (tx, { id }): Promise<EventExplanationAdd> => {
            const { rows } = await tx.query<Row>(ADD_SQL, [
              id,
              input.eventId,
              input.context,
              input.text,
              input.supersedes,
            ]);
            const row = rows[0];
            if (rows.length !== 1 || row === undefined) {
              throw new Error("unconfirmed event explanation");
            }
            const record = recordOf(row);
            if (
              record.eventId !== input.eventId ||
              record.context !== input.context ||
              record.text !== input.text ||
              record.supersedes !== input.supersedes
            ) {
              throw new Error("unconfirmed event explanation");
            }
            return { status: "added", record };
          },
        );
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD422") return { status: "invalid_input" };
        if (code === "ZD409") return { status: "conflict" };
        const refusal = refusalOf(code);
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
    /**
     * The whole trail of a work for its owner or a reader of it, oldest first;
     * for a reader, without the notes beside a sign until the work is submitted.
     */
    async listForWork(token: string, documentId: string): Promise<EventExplanationList> {
      try {
        return await withWork(
          withActor,
          token,
          documentId,
          async (tx, { id }): Promise<EventExplanationList> => {
            const { rows } = await tx.query<Row>(LIST_SQL, [id]);
            const records = rows.map(recordOf);
            if (!records.some((record) => isPasteSignEventId(record.eventId))) {
              return { status: "read", records };
            }
            // Asked after the list: a submission withdrawn in between leaves the notes out.
            const audience = (await tx.query<Audience>(AUDIENCE_SQL, [id])).rows[0];
            const submitted =
              typeof audience?.state === "string" && audience.state !== NOT_SUBMITTED;
            return {
              status: "read",
              records:
                audience?.own === true || submitted
                  ? records
                  : records.filter((record) => !isPasteSignEventId(record.eventId)),
            };
          },
        );
      } catch (error) {
        const refusal = refusalOf(codeOf(error));
        if (refusal !== undefined) return refusal;
        throw error;
      }
    },
  };
}

export type EventExplanations = ReturnType<typeof createEventExplanations>;
