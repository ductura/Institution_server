// SRV-1703 (M6.7, Ductus#2052; D-51, N-05): the database port of a teacher's
// delayed comments and of the last reviewed revision of a work
// (20261129100200). Each call is one withActor transaction over one RPC of
// schema collaboration; the RPCs decide who may (the teacher of the work, and
// for a draft only its author) and a student reaches none of them. The answer
// is a closed status, never a database message or SQLSTATE: ZD401 is
// unauthenticated, ZD403 not_found (one answer for "not yours", "not there"
// and "no relation", C-23), ZD409 conflict, ZD422 invalid, anything else
// unavailable. A row of an unexpected shape is unavailable too. Nothing here
// reads or writes a document, a revision, a segment or a receipt.
//
// V11-RUNDA-PREDANE: the review state also names the submitted revisions of
// the work, so that the changes of a round compare two submissions and never
// the text the student is still writing. They come in the same transaction,
// after get_work_review has found the caller a teacher of the work, from two
// existing RPCs (no migration): app.teacher_work_get names the assignment and
// the student of the work, app.teacher_submission_history every submission of
// that student on that assignment with its revision (the live one, a returned
// one and a withdrawn one alike: each was handed in, with its receipt). The
// state is read again after the history (READ COMMITTED gives each statement
// its own snapshot), so a submission made between the reads is never an error.
//
// SRV-V21-REVIEWEDAT: the state is read through get_work_review_v2
// (20261223360000), get_work_review's body with the instant of the mark
// added; the revision and its instant are both there or both null.
//
// ARH-C1: a mark may name the revision the teacher has seen
// (mark_work_reviewed_v2, 20261227346000): 1 <= seen <= current, else conflict.
// The mark never goes back; the answer is the mark that stands. Without a seen
// revision the call is the one it was and marks the current revision.
// The work is first named by the reference of the request (../work-ref).
import type { ActorTransaction, WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type CommentDraft = {
  readonly threadId: string;
  readonly commentId: string;
  readonly position: number;
  readonly text: string;
  /** The anchor of the thread as stored; null for a general comment. */
  readonly anchor: Readonly<Record<string, unknown>> | null;
  readonly state: "open" | "answered" | "resolved";
  readonly createdWindow: string;
  /** The kind the teacher gave the draft (EDI-R20); null for none. */
  readonly kind: CommentKind | null;
  /** The rubric criterion linked to the thread (OC-22), on the draft that opens it; null for none. */
  readonly criterion: CommentCriterion | null;
};

export type CommentCriterion = {
  readonly rubricVersion: number;
  readonly criterionId: string;
  readonly title: string;
};

/** The kinds of the comment bank (Q-6). */
export type CommentKind = "must" | "sugg" | "q" | "praise";

export type CommentDelayRefusal = {
  readonly status: "unauthenticated" | "not_found" | "invalid" | "conflict" | "unavailable";
};
export type CommentDelayResult<T> = ({ readonly status: "ok" } & T) | CommentDelayRefusal;

/** The reviewed revision (null before the first review) and the current one. */
export type WorkReviewState = {
  readonly reviewedRevision: number | null;
  /**
   * When the caller last marked the work reviewed (SRV-V21-REVIEWEDAT), ISO
   * 8601; null exactly when reviewedRevision is null.
   */
  readonly reviewedAt: string | null;
  readonly currentRevision: number;
  /**
   * The revision of every submission of the work, ascending and distinct,
   * none above the current revision; empty when nothing was ever submitted.
   */
  readonly submittedRevisions: readonly number[];
};

export type CommentDelay = {
  createDraft(
    token: string,
    documentId: string,
    text: string,
    anchor: Readonly<Record<string, unknown>>,
  ): Promise<CommentDelayResult<{ threadId: string }>>;
  /**
   * A draft thread with a kind, and with an anchor that may be null (a general
   * comment on the whole work). invalid for a kind outside the bank's kinds.
   */
  createDraftWithKind(
    token: string,
    documentId: string,
    text: string,
    anchor: Readonly<Record<string, unknown>> | null,
    kind: CommentKind | null,
  ): Promise<CommentDelayResult<{ threadId: string }>>;
  replyDraft(
    token: string,
    documentId: string,
    threadId: string,
    text: string,
  ): Promise<CommentDelayResult<{ commentId: string }>>;
  listDrafts(
    token: string,
    documentId: string,
  ): Promise<CommentDelayResult<{ drafts: readonly CommentDraft[] }>>;
  discardDraft(token: string, commentId: string): Promise<CommentDelayResult<object>>;
  publish(token: string, documentId: string): Promise<CommentDelayResult<{ published: number }>>;
  /**
   * publish, but only when draftIds are exactly the comment ids of the caller's
   * drafts on the work (any case); otherwise conflict and nothing is published.
   */
  publishListed(
    token: string,
    documentId: string,
    draftIds: readonly string[],
  ): Promise<CommentDelayResult<{ published: number }>>;
  markReviewed(
    token: string,
    documentId: string,
    seenRevision?: number,
  ): Promise<CommentDelayResult<{ reviewedRevision: number; reviewedAt: string }>>;
  reviewState(token: string, documentId: string): Promise<CommentDelayResult<WorkReviewState>>;
  submittedRound(
    token: string,
    documentId: string,
  ): Promise<
    CommentDelayResult<{
      readonly fromRevision: number | null;
      readonly toRevision: number | null;
    }>
  >;
};

const SQL = {
  createDraft: "SELECT collaboration.create_comment_draft($1, $2, $3::jsonb) AS id",
  createDraftWithKind: "SELECT collaboration.create_comment_draft_v2($1, $2, $3::jsonb, $4) AS id",
  replyDraft: "SELECT collaboration.reply_comment_draft($1, $2::uuid, $3) AS id",
  listDrafts:
    'SELECT thread_id AS "threadId", comment_id AS "commentId", comment_position AS position, body AS text, anchor, state, created_window AS "createdWindow", kind, criterion FROM collaboration.list_comment_drafts_v2($1)',
  discardDraft: "SELECT collaboration.discard_comment_draft($1::uuid)",
  publish: "SELECT collaboration.publish_comments($1) AS published",
  // The key of create, discard and publish_comments, so no draft of this teacher on this work
  // is written or discarded between the list and the publish of one transaction.
  lockDrafts:
    "SELECT pg_advisory_xact_lock(hashtextextended('comment_draft:' || $1::uuid || app.current_user_id(), 0))",
  markReviewed:
    'SELECT reviewed_revision::text AS "reviewedRevision", reviewed_at AS "reviewedAt" FROM collaboration.mark_work_reviewed($1)',
  markSeenReviewed:
    'SELECT reviewed_revision::text AS "reviewedRevision", reviewed_at AS "reviewedAt" FROM collaboration.mark_work_reviewed_v2($1, $2::bigint)',
  reviewState:
    'SELECT reviewed_revision::text AS "reviewedRevision", reviewed_at AS "reviewedAt", current_revision::text AS "currentRevision" FROM collaboration.get_work_review_v2($1)',
  work: 'SELECT assignment_id::text AS "assignmentId", student_id::text AS "studentId" FROM app.teacher_work_get($1)',
  submittedRound:
    'SELECT from_revision::text AS "fromRevision", to_revision::text AS "toRevision" FROM app.my_submitted_round($1)',
  submissions:
    "SELECT kind, revision::text AS revision FROM app.teacher_submission_history($1::uuid, $2::uuid)",
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** Thrown inside the transaction for a row of an unexpected shape. */
class Malformed extends Error {}
/** Thrown inside the transaction to roll it back as a conflict. */
class Conflict extends Error {}
/** Thrown inside the transaction for a work id that is no id, so it names no work. */
class NoWork extends Error {}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function refusal(thrown: unknown): CommentDelayRefusal {
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD409") return { status: "conflict" };
  if (code === "ZD422") return { status: "invalid" };
  return { status: "unavailable" };
}

const text = (value: unknown): string => {
  if (typeof value !== "string") throw new Malformed();
  return value;
};
const instant = (value: unknown): string => {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw new Malformed();
  return value.toISOString();
};
/** A bigint column read as text: a safe integer, or the call is unavailable. */
const revision = (value: unknown): number => {
  const n = typeof value === "string" && /^\d{1,16}$/u.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(n)) throw new Malformed();
  return n;
};

function toCriterion(value: unknown): CommentCriterion | null {
  if (value === null) return null;
  if (typeof value !== "object") throw new Malformed();
  const { rubricVersion, criterionId, title } = value as Record<string, unknown>;
  if (!Number.isSafeInteger(rubricVersion)) throw new Malformed();
  return {
    rubricVersion: rubricVersion as number,
    criterionId: text(criterionId),
    title: text(title),
  };
}

function toDraft(row: Record<string, unknown>): CommentDraft {
  const { anchor, state, position, kind } = row;
  if (kind !== null && kind !== "must" && kind !== "sugg" && kind !== "q" && kind !== "praise") {
    throw new Malformed();
  }
  if (anchor !== null && (typeof anchor !== "object" || Array.isArray(anchor))) {
    throw new Malformed();
  }
  if (state !== "open" && state !== "answered" && state !== "resolved") throw new Malformed();
  if (!Number.isSafeInteger(position)) throw new Malformed();
  return {
    threadId: text(row.threadId),
    commentId: text(row.commentId),
    position: position as number,
    text: text(row.text),
    anchor: anchor as Record<string, unknown> | null,
    state,
    createdWindow: instant(row.createdWindow),
    kind,
    criterion: toCriterion(row.criterion),
  };
}

export function createCommentDelay(withActor: WithActor): CommentDelay {
  async function settled<T>(work: () => Promise<T>): Promise<T | CommentDelayRefusal> {
    try {
      return await work();
    } catch (thrown) {
      if (thrown instanceof Conflict) return { status: "conflict" };
      if (thrown instanceof NoWork) return { status: "not_found" };
      return thrown instanceof Malformed ? { status: "unavailable" } : refusal(thrown);
    }
  }
  /** One call on the work the reference of the request names. */
  const run = <T>(
    token: string,
    documentId: string,
    fn: (tx: ActorTransaction, workId: string) => Promise<T>,
  ) => settled(() => withWork(withActor, token, documentId, (tx, { id }) => fn(tx, id)));
  const rowsOf = async (tx: ActorTransaction, sql: string, params: unknown[]) =>
    (await tx.query<Record<string, unknown>>(sql, params)).rows;
  const one = async (tx: ActorTransaction, sql: string, params: unknown[]) => {
    const rows = await rowsOf(tx, sql, params);
    if (rows.length !== 1) throw new Malformed();
    return rows[0]!;
  };

  // The submissions of the work, or null when the work names no student of an
  // assignment the caller teaches (a work outside the teacher's list has no
  // round to compare). A row other than a submission or a withdrawal, or a
  // revision below 1, is unavailable.
  const submissionsOf = async (
    tx: ActorTransaction,
    documentId: string,
  ): Promise<readonly number[] | null> => {
    const works = await rowsOf(tx, SQL.work, [documentId]);
    if (works.length === 0) return null;
    const work = works[0]!;
    if (
      works.length !== 1 ||
      typeof work.assignmentId !== "string" ||
      !UUID.test(work.assignmentId) ||
      typeof work.studentId !== "string" ||
      !UUID.test(work.studentId)
    ) {
      throw new Malformed();
    }
    const found = new Set<number>();
    for (const event of await rowsOf(tx, SQL.submissions, [work.assignmentId, work.studentId])) {
      if (event.kind !== "submission" && event.kind !== "withdrawal") throw new Malformed();
      const at = revision(event.revision);
      if (at < 1) throw new Malformed();
      if (event.kind === "submission") found.add(at);
    }
    return [...found].sort((a, b) => a - b);
  };

  const reviewRow = async (tx: ActorTransaction, documentId: string) => {
    const row = await one(tx, SQL.reviewState, [documentId]);
    // The revision and its instant come from one row of the mark: both or neither.
    if ((row.reviewedRevision === null) !== (row.reviewedAt === null)) throw new Malformed();
    return {
      reviewedRevision: row.reviewedRevision === null ? null : revision(row.reviewedRevision),
      reviewedAt: row.reviewedAt === null ? null : instant(row.reviewedAt),
      currentRevision: revision(row.currentRevision),
    };
  };

  const published = async (tx: ActorTransaction, documentId: string) => {
    const count = (await one(tx, SQL.publish, [documentId])).published;
    if (!Number.isSafeInteger(count) || (count as number) < 1) throw new Malformed();
    return count as number;
  };

  return {
    createDraft: (token, documentId, body, anchor) =>
      run(token, documentId, async (tx, workId) => ({
        status: "ok" as const,
        threadId: text((await one(tx, SQL.createDraft, [workId, body, JSON.stringify(anchor)])).id),
      })),
    createDraftWithKind: (token, documentId, body, anchor, kind) =>
      run(token, documentId, async (tx, workId) => ({
        status: "ok" as const,
        threadId: text(
          (
            await one(tx, SQL.createDraftWithKind, [
              workId,
              body,
              anchor === null ? null : JSON.stringify(anchor),
              kind,
            ])
          ).id,
        ),
      })),
    replyDraft: (token, documentId, threadId, body) =>
      run(token, documentId, async (tx, workId) => ({
        status: "ok" as const,
        commentId: text((await one(tx, SQL.replyDraft, [workId, threadId, body])).id),
      })),
    listDrafts: (token, documentId) =>
      run(token, documentId, async (tx, workId) => ({
        status: "ok" as const,
        drafts: (await rowsOf(tx, SQL.listDrafts, [workId])).map(toDraft),
      })),
    discardDraft: (token, commentId) =>
      settled(() =>
        withActor(token, async (tx) => {
          await rowsOf(tx, SQL.discardDraft, [commentId]);
          return { status: "ok" as const };
        }),
      ),
    publish: (token, documentId) =>
      run(token, documentId, async (tx, workId) => ({
        status: "ok" as const,
        published: await published(tx, workId),
      })),
    // The list and the publish run under the advisory lock the draft functions
    // take, so a discard and a new draft cannot fall between them; a count
    // other than the list still rolls everything back.
    publishListed: (token, documentId, draftIds) =>
      run(token, documentId, async (tx, workId) => {
        // The lock is the only call here that casts the work id itself: 22P02 is a
        // path that is no id (404), and any other error of the lock stays 503.
        await rowsOf(tx, SQL.lockDrafts, [workId]).catch((thrown: unknown) => {
          throw codeOf(thrown) === "22P02" ? new NoWork() : thrown;
        });
        const seen = new Set(draftIds.map((id) => id.toLowerCase()));
        const drafts = (await rowsOf(tx, SQL.listDrafts, [workId])).map(toDraft);
        const own = new Set(drafts.map((d) => d.commentId.toLowerCase()));
        if (
          seen.size !== draftIds.length ||
          own.size !== seen.size ||
          [...own].some((id) => !seen.has(id))
        ) {
          throw new Conflict();
        }
        const count = await published(tx, workId);
        if (count !== own.size) throw new Conflict();
        return { status: "ok" as const, published: count };
      }),
    markReviewed: (token, documentId, seenRevision) =>
      run(token, documentId, async (tx, workId) => {
        const row =
          seenRevision === undefined
            ? await one(tx, SQL.markReviewed, [workId])
            : await one(tx, SQL.markSeenReviewed, [workId, seenRevision]);
        const reviewedRevision = revision(row.reviewedRevision);
        if (reviewedRevision < 1) throw new Malformed();
        return { status: "ok" as const, reviewedRevision, reviewedAt: instant(row.reviewedAt) };
      }),
    submittedRound: (token, documentId) =>
      run(token, documentId, async (tx, workId) => {
        const row = await one(tx, SQL.submittedRound, [workId]);
        const fromRevision = row.fromRevision === null ? null : revision(row.fromRevision);
        const toRevision = row.toRevision === null ? null : revision(row.toRevision);
        if (
          (toRevision !== null && toRevision < 1) ||
          (fromRevision !== null &&
            (fromRevision < 1 || toRevision === null || fromRevision >= toRevision))
        ) {
          throw new Malformed();
        }
        return { status: "ok" as const, fromRevision, toRevision };
      }),
    reviewState: (token, documentId) =>
      run(token, documentId, async (tx, workId) => {
        // First: it refuses everybody but a teacher of the work (ZD403).
        const first = await reviewRow(tx, workId);
        const submitted = await submissionsOf(tx, workId);
        if (submitted === null) return { status: "ok" as const, ...first, submittedRevisions: [] };
        // READ COMMITTED: each statement has its own snapshot, so a submission
        // recorded after the first read may already be in the history. The state
        // is read again after the history: revisions only grow, so every
        // submission the history saw is at or below this current revision, and
        // one above it is a record the server cannot vouch for.
        const state = await reviewRow(tx, workId);
        if (submitted.some((at) => at > state.currentRevision)) throw new Malformed();
        return { status: "ok" as const, ...state, submittedRevisions: submitted };
      }),
  };
}
