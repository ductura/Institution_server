// SRV-PREDANO-4 (Ductus#2071): the database port of the mentor's closing review
// of a submitted work (20261223570000). Each call is one withActor transaction
// over one RPC of schema collaboration; the RPCs decide who may (a teacher of the
// work for the draft and the publication, only the author reads a draft, and the
// student owner for the latest publication). The answer is a closed status, never
// a database message or SQLSTATE: ZD401 is unauthenticated, ZD403 not_found (one
// answer for "not yours", "not there" and "no relation", C-23), ZD409 conflict,
// ZD422 invalid, anything else unavailable. A row of an unexpected shape is
// unavailable too. No grade is read or written here.
import type { ActorTransaction, WithActor } from "../index.ts";

export type WorkConclusionDraft = { readonly text: string; readonly updatedAt: string };
export type WorkConclusionPublished = { readonly text: string; readonly publishedAt: string };
/** The teacher's view: the own draft and the latest publication of the work. */
export type TeacherWorkConclusion = {
  readonly draft: WorkConclusionDraft | null;
  readonly published: WorkConclusionPublished | null;
};

export type WorkConclusionRefusal = {
  readonly status: "unauthenticated" | "not_found" | "conflict" | "invalid" | "unavailable";
};
type Answer<T> = Promise<({ readonly status: "ok" } & T) | WorkConclusionRefusal>;

export type WorkConclusions = {
  forTeacher(token: string, documentId: string): Answer<{ readonly view: TeacherWorkConclusion }>;
  /** Sets the caller's own draft; null clears it. */
  saveDraft(
    token: string,
    documentId: string,
    text: string | null,
  ): Answer<{ readonly view: TeacherWorkConclusion }>;
  publish(token: string, documentId: string): Answer<{ readonly view: TeacherWorkConclusion }>;
  /** The owner's read: null before the first publication. */
  forStudent(
    token: string,
    documentId: string,
  ): Answer<{ readonly published: WorkConclusionPublished | null }>;
};

const VIEW = "draft_body, draft_updated_at, published_body, published_at";
const SQL = {
  forTeacher: `SELECT ${VIEW} FROM collaboration.teacher_work_conclusion($1)`,
  saveDraft: `SELECT ${VIEW} FROM collaboration.save_work_conclusion_draft($1, $2)`,
  publish: `SELECT ${VIEW} FROM collaboration.publish_work_conclusion($1)`,
  forStudent: "SELECT body, published_at FROM collaboration.student_work_conclusion($1)",
} as const;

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

function refusal(thrown: unknown): WorkConclusionRefusal {
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD409") return { status: "conflict" };
  if (code === "ZD422") return { status: "invalid" };
  return { status: "unavailable" };
}

/** An instant as the wire carries it (milliseconds, Z); anything else is malformed. */
function instantOf(value: unknown): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw new Malformed();
  return value.toISOString();
}

/** A text and its instant, both present or both null. */
function pairOf(text: unknown, at: unknown): { text: string; at: string } | null {
  if (text === null && at === null) return null;
  if (typeof text !== "string" || text === "") throw new Malformed();
  return { text, at: instantOf(at) };
}

function viewOf(rows: readonly Record<string, unknown>[]): TeacherWorkConclusion {
  if (rows.length !== 1) throw new Malformed();
  const row = rows[0]!;
  const draft = pairOf(row.draft_body, row.draft_updated_at);
  const published = pairOf(row.published_body, row.published_at);
  return {
    draft: draft === null ? null : { text: draft.text, updatedAt: draft.at },
    published: published === null ? null : { text: published.text, publishedAt: published.at },
  };
}

export function createWorkConclusions(withActor: WithActor): WorkConclusions {
  async function run<T>(
    token: string,
    fn: (tx: ActorTransaction) => Promise<T>,
  ): Promise<T | WorkConclusionRefusal> {
    try {
      return await withActor(token, fn);
    } catch (thrown) {
      return thrown instanceof Malformed ? { status: "unavailable" } : refusal(thrown);
    }
  }
  const rowsOf = async (tx: ActorTransaction, sql: string, params: unknown[]) =>
    (await tx.query<Record<string, unknown>>(sql, params)).rows;
  const view = (sql: string, params: unknown[]) => async (tx: ActorTransaction) => ({
    status: "ok" as const,
    view: viewOf(await rowsOf(tx, sql, params)),
  });

  return {
    forTeacher: (token, documentId) => run(token, view(SQL.forTeacher, [documentId])),
    saveDraft: (token, documentId, text) => run(token, view(SQL.saveDraft, [documentId, text])),
    publish: (token, documentId) =>
      run(token, async (tx) => {
        const answer = await view(SQL.publish, [documentId])(tx);
        // A publication always answers the draft it published and the publication itself.
        if (answer.view.draft === null || answer.view.published === null) throw new Malformed();
        return answer;
      }),
    forStudent: (token, documentId) =>
      run(token, async (tx) => {
        const rows = await rowsOf(tx, SQL.forStudent, [documentId]);
        if (rows.length > 1) throw new Malformed();
        const pair = rows.length === 0 ? null : pairOf(rows[0]!.body, rows[0]!.published_at);
        if (rows.length === 1 && pair === null) throw new Malformed();
        return {
          status: "ok" as const,
          published: pair === null ? null : { text: pair.text, publishedAt: pair.at },
        };
      }),
  };
}
