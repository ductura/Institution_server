// SRV-PREDANO-2 (Ductus#2071, LAB-EDITOR c.7667121802): the database port of
// the mentor's questions for the defence of a work (20261223540000). Each call
// is one withActor transaction over one RPC of schema collaboration; the RPCs
// decide who may (a teacher of the work) and only ever return the caller's
// own rows. A question is never part of a view of the work: nothing here reads
// or writes the document, and the student has no call that reaches one. The
// answer is a closed status, never a database message or SQLSTATE: ZD401 is
// unauthenticated, ZD403 not_found (one answer for "not yours", "not there"
// and "no relation", C-23), ZD422 invalid, ZD409 (the request key was used
// for other content) invalid too, because the route declares no 409, anything else unavailable. A row of
// an unexpected shape is unavailable too.
// The work is first named by the reference of the request (../work-ref).
import type { ActorTransaction, WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type DefenceQuestion = {
  readonly questionId: string;
  readonly body: string;
  /** The text anchor as stored; null for a question on the work as a whole. */
  readonly anchor: Readonly<Record<string, unknown>> | null;
  readonly createdAt: string;
};

export type DefenceQuestionRefusal = {
  readonly status: "unauthenticated" | "not_found" | "invalid" | "unavailable";
};

export type TeacherDefenceQuestions = {
  create(
    token: string,
    documentId: string,
    body: string,
    anchor: Readonly<Record<string, unknown>> | null,
    requestKey?: string,
  ): Promise<
    | { readonly status: "created"; readonly id: string; readonly createdAt: string }
    | DefenceQuestionRefusal
  >;
  list(
    token: string,
    documentId: string,
  ): Promise<
    { readonly status: "ok"; readonly items: readonly DefenceQuestion[] } | DefenceQuestionRefusal
  >;
};

const SQL = {
  create:
    'SELECT question_id AS id, created_at AS "createdAt" FROM collaboration.create_defence_question($1, $2, $3::jsonb)',
  createWithKey:
    'SELECT question_id AS id, created_at AS "createdAt" FROM collaboration.create_defence_question_with_key($1, $2::uuid, $3, $4::jsonb)',
  list: 'SELECT question_id AS "questionId", body, anchor, created_at AS "createdAt" FROM collaboration.list_defence_questions($1)',
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Thrown inside the transaction for a row of an unexpected shape. */
class Malformed extends Error {}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function refusal(thrown: unknown): DefenceQuestionRefusal {
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD422" || code === "ZD409") return { status: "invalid" };
  return { status: "unavailable" };
}

function iso(value: unknown): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw new Malformed();
  return value.toISOString();
}
function uuid(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value)) throw new Malformed();
  return value;
}
function text(value: unknown): string {
  if (typeof value !== "string") throw new Malformed();
  return value;
}
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toQuestion(row: Record<string, unknown>): DefenceQuestion {
  if (row.anchor !== null && !isObject(row.anchor)) throw new Malformed();
  return {
    questionId: uuid(row.questionId),
    body: text(row.body),
    anchor: row.anchor,
    createdAt: iso(row.createdAt),
  };
}

export function createTeacherDefenceQuestions(withActor: WithActor): TeacherDefenceQuestions {
  async function run<T>(
    token: string,
    documentId: string,
    fn: (tx: ActorTransaction, workId: string) => Promise<T>,
  ): Promise<T | DefenceQuestionRefusal> {
    try {
      return await withWork(withActor, token, documentId, (tx, { id }) => fn(tx, id));
    } catch (thrown) {
      return thrown instanceof Malformed ? { status: "unavailable" } : refusal(thrown);
    }
  }
  const rowsOf = async (tx: ActorTransaction, sql: string, params: unknown[]) =>
    (await tx.query<Record<string, unknown>>(sql, params)).rows;

  return {
    create: (token, documentId, body, anchor, requestKey) =>
      run(token, documentId, async (tx, workId) => {
        const stored = anchor === null ? null : JSON.stringify(anchor);
        const rows =
          requestKey === undefined
            ? await rowsOf(tx, SQL.create, [workId, body, stored])
            : await rowsOf(tx, SQL.createWithKey, [workId, requestKey, body, stored]);
        if (rows.length !== 1) throw new Malformed();
        return {
          status: "created" as const,
          id: uuid(rows[0]!.id),
          createdAt: iso(rows[0]!.createdAt),
        };
      }),
    list: (token, documentId) =>
      run(token, documentId, async (tx, workId) => ({
        status: "ok" as const,
        items: (await rowsOf(tx, SQL.list, [workId])).map(toQuestion),
      })),
  };
}
