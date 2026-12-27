// Where the comments and the declarations of a work stand in its replay
// (docs/contracts/replay-moments-v1.md, R-13-SRV). app.read_replay_moments
// decides on every request who reads what and logs a teacher's read; the
// reference of the work is resolved first, so a label holds under anonymous
// grading. No access and an unknown work are one not_found (C-23).
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type ReplayComment = {
  readonly threadId: string;
  readonly commentId: string;
  /** 0 is before the first saved revision. */
  readonly revision: number;
};
export type ReplayDeclaration = { readonly attempt: number; readonly revision: number };

export type ReplayMoments = (
  token: string,
  documentRef: string,
) => Promise<
  | {
      readonly status: "ok";
      readonly comments: readonly ReplayComment[];
      readonly declarations: readonly ReplayDeclaration[];
    }
  | { readonly status: "unauthenticated" | "not_found" | "unavailable" }
>;

const READ =
  "SELECT kind, thread_id::text, comment_id::text, attempt, revision::text FROM app.read_replay_moments($1)";
const REVISION = /^(?:0|[1-9][0-9]{0,15})$/;

function momentsOf(rows: readonly Record<string, unknown>[]) {
  const comments: ReplayComment[] = [];
  const declarations: ReplayDeclaration[] = [];
  for (const {
    kind,
    thread_id: threadId,
    comment_id: commentId,
    attempt,
    revision: text,
  } of rows) {
    const revision = typeof text === "string" && REVISION.test(text) ? Number(text) : NaN;
    if (!Number.isSafeInteger(revision)) throw new Error("Unexpected replay moment");
    if (kind === "comment" && typeof threadId === "string" && typeof commentId === "string") {
      comments.push({ threadId, commentId, revision });
    } else if (kind === "declaration" && Number.isSafeInteger(attempt)) {
      declarations.push({ attempt: attempt as number, revision });
    } else {
      throw new Error("Unexpected replay moment");
    }
  }
  return { comments, declarations };
}

export function createReplayMoments(withActor: WithActor): ReplayMoments {
  return async (token, documentRef) => {
    try {
      return await withWork(withActor, token, documentRef, async (tx, { id }) => {
        const { rows } = await tx.query<Record<string, unknown>>(READ, [id]);
        return { status: "ok" as const, ...momentsOf(rows) };
      });
    } catch (error) {
      const code = error && typeof error === "object" ? Reflect.get(error, "code") : undefined;
      if (code === "ZD401") return { status: "unauthenticated" };
      if (code === "ZD403") return { status: "not_found" };
      return { status: "unavailable" };
    }
  };
}
