// POST-SRV-PREDLOSCI-KOMENTARA (migration 20261223260000_feedback_snippet.sql): the port of a
// teacher's feedback snippets. Every read and write goes through an RPC, never the table, and
// the owner and institution come only from the session. The database decides who may: the
// list and an add need a confirmed teacher role; a change and a removal only the owner.
//
// Refusals are outcomes, never thrown: ZD401 unauthorized; ZD403 forbidden for the list and an
// add, not_found for a change and a removal (one answer for every refusal, C-23); ZD409
// limit_reached (the 200th snippet already exists); ZD422 invalid_input. Anything else is
// thrown, and so is an answer of another shape.
import type { WithActor } from "../index.ts";

export type FeedbackSnippet = {
  readonly id: string;
  readonly text: string;
  readonly sharedCourseId: string | null;
  readonly mine: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
};
export type FeedbackSnippetInput = {
  readonly text: string;
  readonly sharedCourseId?: string | null;
};

type Unauthorized = { readonly status: "unauthorized" };
export type FeedbackSnippetList =
  | { readonly status: "listed"; readonly snippets: readonly FeedbackSnippet[] }
  | Unauthorized
  | { readonly status: "forbidden" };
export type FeedbackSnippetCreate =
  | { readonly status: "created"; readonly snippet: FeedbackSnippet }
  | Unauthorized
  | { readonly status: "forbidden" | "limit_reached" | "invalid_input" };
export type FeedbackSnippetUpdate =
  | { readonly status: "updated"; readonly snippet: FeedbackSnippet }
  | Unauthorized
  | { readonly status: "not_found" | "invalid_input" };
export type FeedbackSnippetDelete =
  { readonly status: "deleted" } | Unauthorized | { readonly status: "not_found" };

export type FeedbackSnippets = {
  list(token: string): Promise<FeedbackSnippetList>;
  create(token: string, input: FeedbackSnippetInput): Promise<FeedbackSnippetCreate>;
  update(token: string, id: string, input: FeedbackSnippetInput): Promise<FeedbackSnippetUpdate>;
  remove(token: string, id: string): Promise<FeedbackSnippetDelete>;
};

const COLUMNS =
  'id::text AS id, body, shared_course_id::text AS "sharedCourseId", mine, created_at AS "createdAt", updated_at AS "updatedAt"';
const LIST_SQL = `SELECT ${COLUMNS} FROM institution.feedback_snippets()`;
const CREATE_SQL = `SELECT ${COLUMNS} FROM institution.create_feedback_snippet($1::text, $2::uuid)`;
const UPDATE_SQL = `SELECT ${COLUMNS} FROM institution.update_feedback_snippet($1::uuid, $2::text, $3::uuid)`;
const DELETE_SQL = "SELECT institution.delete_feedback_snippet($1::uuid)";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

type Row = Record<string, unknown>;

/** One row as a snippet, checked; any other shape throws. */
export function snippetOf(row: Row | undefined): FeedbackSnippet {
  if (
    row === undefined ||
    typeof row.id !== "string" ||
    !UUID.test(row.id) ||
    typeof row.body !== "string" ||
    row.body === "" ||
    !(
      row.sharedCourseId === null ||
      (typeof row.sharedCourseId === "string" && UUID.test(row.sharedCourseId))
    ) ||
    typeof row.mine !== "boolean" ||
    !(row.createdAt instanceof Date) ||
    !(row.updatedAt instanceof Date) ||
    Number.isNaN(row.createdAt.getTime()) ||
    Number.isNaN(row.updatedAt.getTime())
  ) {
    throw new Error("feedbackSnippets: malformed row");
  }
  return {
    id: row.id,
    text: row.body,
    sharedCourseId: row.sharedCourseId as string | null,
    mine: row.mine,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Exactly one row, as a snippet; none or more throws. */
function oneSnippet(rows: readonly Row[]): FeedbackSnippet {
  if (rows.length !== 1) throw new Error("feedbackSnippets: expected one row");
  return snippetOf(rows[0]);
}

function codeOf(error: unknown): unknown {
  return (error as { code?: unknown } | null)?.code;
}

export function createFeedbackSnippets(withActor: WithActor): FeedbackSnippets {
  return {
    async list(token) {
      try {
        const snippets = await withActor(token, async (tx) =>
          (await tx.query<Row>(LIST_SQL)).rows.map((row) => snippetOf(row)),
        );
        return { status: "listed", snippets };
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD401") return { status: "unauthorized" };
        if (code === "ZD403") return { status: "forbidden" };
        throw error;
      }
    },
    async create(token, input) {
      try {
        const snippet = await withActor(token, async (tx) =>
          // Checked inside the transaction: an answer of another shape undoes the write.
          oneSnippet(
            (await tx.query<Row>(CREATE_SQL, [input.text, input.sharedCourseId ?? null])).rows,
          ),
        );
        return { status: "created", snippet };
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD401") return { status: "unauthorized" };
        if (code === "ZD403") return { status: "forbidden" };
        if (code === "ZD409") return { status: "limit_reached" };
        if (code === "ZD422") return { status: "invalid_input" };
        throw error;
      }
    },
    async update(token, id, input) {
      try {
        const snippet = await withActor(token, async (tx) =>
          oneSnippet(
            (await tx.query<Row>(UPDATE_SQL, [id, input.text, input.sharedCourseId ?? null])).rows,
          ),
        );
        return { status: "updated", snippet };
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD401") return { status: "unauthorized" };
        if (code === "ZD403") return { status: "not_found" };
        if (code === "ZD422") return { status: "invalid_input" };
        throw error;
      }
    },
    async remove(token, id) {
      try {
        await withActor(token, async (tx) => {
          await tx.query(DELETE_SQL, [id]);
        });
        return { status: "deleted" };
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD401") return { status: "unauthorized" };
        if (code === "ZD403") return { status: "not_found" };
        throw error;
      }
    },
  };
}
