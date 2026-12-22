// NF-N-SKUPNO-SRV (Ductus#2064): the teacher of an assignment publishes every own draft comment
// on several works of it. No new database object. The whole request is one transaction:
//
//   1. app.teacher_work_get names the assignment of each work for a teacher of it; a work it does
//      not answer for, or one of another assignment, is not_found and nothing is published;
//   2. each work in the order sent, as publishListed does it: the drafts key of the teacher on
//      the work is locked, the own drafts are listed (ZD403 for a caller that is not the teacher
//      of the work: the whole request is not_found), and if there is none the work is skipped
//      with no_drafts; otherwise collaboration.publish_comments publishes them all at one instant
//      (D-51) and must publish exactly the listed number, or the request is a conflict.
// The work is first named by the reference of the request (../work-ref).
import type { WithActor } from "../index.ts";
import { requireWorksOf, validBatch, WorkBatchRefused } from "../return-for-revision/index.ts";
import { holdShownSubmission } from "../shown-submission/index.ts";
import { withWorks } from "../work-ref/index.ts";

/** The most works of one request. */
export const COMMENTS_PUBLISH_LIMIT = 200;

export type CommentsPublishItem =
  | { readonly documentId: string; readonly outcome: "published"; readonly published: number }
  | { readonly documentId: string; readonly outcome: "skipped"; readonly reason: "no_drafts" };

export type CommentsPublishResult =
  | { readonly status: "published"; readonly items: readonly CommentsPublishItem[] }
  | { readonly status: "unauthorized" | "not_found" | "conflict" };

const LOCK_SQL =
  "SELECT pg_advisory_xact_lock(hashtextextended('comment_draft:' || $1::text || app.current_user_id(), 0))";
const DRAFTS_SQL = "SELECT comment_id FROM collaboration.list_comment_drafts($1)";
const PUBLISH_SQL = "SELECT collaboration.publish_comments($1) AS published";

/** Thrown inside the transaction: the count published is not the count listed. */
class Conflict extends Error {}

function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

export function createCommentsPublishOnWorks(withActor: WithActor) {
  return {
    /** The teacher of the assignment publishes the own drafts on each of the named works. */
    async publishOnWorks(
      token: string,
      assignmentId: string,
      documentIds: readonly string[],
      /** ARH-C1: the submission shown of each work, in the same order (null: none), if given. */
      expectedSubmissionIds?: readonly (string | null)[],
    ): Promise<CommentsPublishResult> {
      if (!validBatch(assignmentId, documentIds, COMMENTS_PUBLISH_LIMIT)) {
        return { status: "not_found" };
      }
      try {
        const items = await withWorks(withActor, token, documentIds, async (tx, works) => {
          const ids: string[] = works.map(({ id }) => id);
          // Two references of one work are the same work twice: refused as a repeated id is.
          if (new Set(ids).size !== ids.length) throw new WorkBatchRefused("not_found");
          await requireWorksOf(tx, assignmentId, ids);
          // Every work is compared before anything is published, in one order for all requests.
          const shown = ids.map((id, index) => [id, expectedSubmissionIds?.[index]] as const);
          for (const [id, submission] of shown.toSorted(([a], [b]) => (a < b ? -1 : 1))) {
            await holdShownSubmission(tx, id, submission);
          }
          const out: CommentsPublishItem[] = [];
          for (const { id, shownId: documentId } of works) {
            await tx.query(LOCK_SQL, [id]);
            const drafts = (await tx.query(DRAFTS_SQL, [id])).rows.length;
            if (drafts === 0) {
              out.push({ documentId, outcome: "skipped", reason: "no_drafts" });
              continue;
            }
            const { rows } = await tx.query<{ published: unknown }>(PUBLISH_SQL, [id]);
            const published = rows[0]?.published;
            if (rows.length !== 1 || published !== drafts) throw new Conflict();
            out.push({ documentId, outcome: "published", published: drafts });
          }
          return out;
        });
        return { status: "published", items };
      } catch (error) {
        if (error instanceof Conflict) return { status: "conflict" };
        if (error instanceof WorkBatchRefused) {
          return { status: error.status === "unauthorized" ? "unauthorized" : "not_found" };
        }
        const code = codeOf(error);
        if (code === "ZD401") return { status: "unauthorized" };
        if (code === "ZD403") return { status: "not_found" };
        if (code === "ZD409") return { status: "conflict" };
        throw error;
      }
    },
  };
}

export type CommentsPublishOnWorks = ReturnType<typeof createCommentsPublishOnWorks>;
