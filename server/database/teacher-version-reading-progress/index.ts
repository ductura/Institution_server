// SRV-PREDANO-7 (Ductus#2071 c.7667436658): the database port of the teacher's
// reading progress on one submitted version of a work (20261223980000), the
// version-keyed twin of teacher-reading-progress (SRV-PREDANO-3). Each call is
// one withActor transaction over one RPC of schema collaboration; the RPCs
// decide who may (a teacher of the work, only the author reads the rows) and
// which revision is a version (submitted and not withdrawn). The answer is a
// closed status, never a database message or SQLSTATE: ZD401 is
// unauthenticated, ZD403 not_found (one answer for "not yours", "not there",
// "not a version" and "no relation", C-23), ZD422 invalid, anything else
// unavailable. A row of an unexpected shape is unavailable too. Nothing here
// reads or writes the work.
// The work is first named by the reference of the request (../work-ref).
import type { ActorTransaction, ReadChapter, WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type VersionReadingProgressRefusal = {
  readonly status: "unauthenticated" | "not_found" | "invalid" | "unavailable";
};

export type TeacherVersionReadingProgress = {
  list(
    token: string,
    documentId: string,
    revision: number,
  ): Promise<
    | { readonly status: "ok"; readonly chapters: readonly ReadChapter[] }
    | VersionReadingProgressRefusal
  >;
  /** Replaces the caller's chapters in one version; the ids must already be distinct UUIDs. */
  save(
    token: string,
    documentId: string,
    revision: number,
    nodeIds: readonly string[],
  ): Promise<
    | { readonly status: "saved"; readonly chapters: readonly ReadChapter[] }
    | VersionReadingProgressRefusal
  >;
};

const NODE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const SQL = {
  list: 'SELECT node_id AS "nodeId", read_at AS "readAt" FROM collaboration.list_version_reading_progress($1, $2::bigint)',
  save: 'SELECT node_id AS "nodeId", read_at AS "readAt" FROM collaboration.save_version_reading_progress($1, $2::bigint, $3::uuid[])',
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

function refusal(thrown: unknown): VersionReadingProgressRefusal {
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

export function createTeacherVersionReadingProgress(
  withActor: WithActor,
): TeacherVersionReadingProgress {
  async function run<T>(
    token: string,
    documentId: string,
    revision: number,
    fn: (tx: ActorTransaction, workId: string) => Promise<T>,
  ): Promise<T | VersionReadingProgressRefusal> {
    // A revision is a positive safe integer; anything else never reaches the database.
    if (!Number.isSafeInteger(revision) || revision < 1) return { status: "invalid" };
    try {
      return await withWork(withActor, token, documentId, (tx, { id }) => fn(tx, id));
    } catch (thrown) {
      return thrown instanceof Malformed ? { status: "unavailable" } : refusal(thrown);
    }
  }
  const rowsOf = async (tx: ActorTransaction, sql: string, params: unknown[]) =>
    (await tx.query<Record<string, unknown>>(sql, params)).rows;

  return {
    list: (token, documentId, revision) =>
      run(token, documentId, revision, async (tx, workId) => ({
        status: "ok" as const,
        chapters: chaptersOf(await rowsOf(tx, SQL.list, [workId, revision])),
      })),
    save: (token, documentId, revision, nodeIds) =>
      run(token, documentId, revision, async (tx, workId) => {
        const chapters = chaptersOf(await rowsOf(tx, SQL.save, [workId, revision, [...nodeIds]]));
        // What is kept is exactly what was sent.
        const sent = new Set(nodeIds);
        if (chapters.length !== sent.size || chapters.some(({ nodeId }) => !sent.has(nodeId))) {
          throw new Malformed();
        }
        return { status: "saved" as const, chapters };
      }),
  };
}
