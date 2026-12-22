// SRV-PREDANO-3 (Ductus#2071 c.7667121802): the database port of the mentor's
// reading progress on a work (20261223450000). Each call is one withActor
// transaction over one RPC of schema collaboration; the RPCs decide who may (a
// teacher of the work, and only the author reads the rows). The answer is a
// closed status, never a database message or SQLSTATE: ZD401 is
// unauthenticated, ZD403 not_found (one answer for "not yours", "not there" and
// "no relation", C-23), ZD422 invalid, anything else unavailable. A row of an
// unexpected shape is unavailable too. Nothing here reads or writes the work.
// The work is first named by the reference of the request (../work-ref).
import type { ActorTransaction, WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

/** One chapter marked as read: a node of the document, lowercase, and when. */
export type ReadChapter = { readonly nodeId: string; readonly readAt: string };

export type ReadingProgressRefusal = {
  readonly status: "unauthenticated" | "not_found" | "invalid" | "unavailable";
};

export type TeacherReadingProgress = {
  list(
    token: string,
    documentId: string,
  ): Promise<
    { readonly status: "ok"; readonly chapters: readonly ReadChapter[] } | ReadingProgressRefusal
  >;
  /** Replaces the caller's chapters; the ids must already be distinct UUIDs. */
  save(
    token: string,
    documentId: string,
    nodeIds: readonly string[],
  ): Promise<
    { readonly status: "saved"; readonly chapters: readonly ReadChapter[] } | ReadingProgressRefusal
  >;
};

const NODE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const SQL = {
  list: 'SELECT node_id AS "nodeId", read_at AS "readAt" FROM collaboration.list_reading_progress($1)',
  save: 'SELECT node_id AS "nodeId", read_at AS "readAt" FROM collaboration.save_reading_progress($1, $2::uuid[])',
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

function refusal(thrown: unknown): ReadingProgressRefusal {
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD422") return { status: "invalid" };
  return { status: "unavailable" };
}

function toChapter(row: Record<string, unknown>): ReadChapter {
  const { nodeId, readAt } = row;
  if (typeof nodeId !== "string" || !NODE.test(nodeId)) throw new Malformed();
  if (!(readAt instanceof Date) || Number.isNaN(readAt.getTime())) throw new Malformed();
  return { nodeId, readAt: readAt.toISOString() };
}

/** Distinct chapters, or the answer is unavailable. */
function chaptersOf(rows: readonly Record<string, unknown>[]): readonly ReadChapter[] {
  const chapters = rows.map(toChapter);
  if (new Set(chapters.map((chapter) => chapter.nodeId)).size !== chapters.length) {
    throw new Malformed();
  }
  return chapters;
}

export function createTeacherReadingProgress(withActor: WithActor): TeacherReadingProgress {
  async function run<T>(
    token: string,
    documentId: string,
    fn: (tx: ActorTransaction, workId: string) => Promise<T>,
  ): Promise<T | ReadingProgressRefusal> {
    try {
      return await withWork(withActor, token, documentId, (tx, { id }) => fn(tx, id));
    } catch (thrown) {
      return thrown instanceof Malformed ? { status: "unavailable" } : refusal(thrown);
    }
  }
  const rowsOf = async (tx: ActorTransaction, sql: string, params: unknown[]) =>
    (await tx.query<Record<string, unknown>>(sql, params)).rows;

  return {
    list: (token, documentId) =>
      run(token, documentId, async (tx, workId) => ({
        status: "ok" as const,
        chapters: chaptersOf(await rowsOf(tx, SQL.list, [workId])),
      })),
    save: (token, documentId, nodeIds) =>
      run(token, documentId, async (tx, workId) => {
        const chapters = chaptersOf(await rowsOf(tx, SQL.save, [workId, [...nodeIds]]));
        // What is kept is exactly what was sent.
        const sent = new Set(nodeIds);
        if (chapters.length !== sent.size || chapters.some(({ nodeId }) => !sent.has(nodeId))) {
          throw new Malformed();
        }
        return { status: "saved" as const, chapters };
      }),
  };
}
