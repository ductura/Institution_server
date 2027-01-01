// The comments a DOCX with comments prints (ED-POB-58-SRV), from the very list
// both sides read in the editor: collaboration.list_comments_v3. It decides who
// may read (the student of the work and its teacher, by actor_role) and holds
// only published comments, so a teacher's draft and private notes never leave
// it. Nothing here writes.
import type { TextAnchor, WorkComment } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type WorkComments =
  | { readonly status: "found"; readonly comments: readonly WorkComment[] }
  | { readonly status: "not_found" }
  | { readonly status: "unauthenticated" }
  /** A row the reader cannot vouch for: no file, never a file with a comment missing. */
  | { readonly status: "unavailable"; readonly reason: "comments_malformed" };

export type WorkCommentsReader = (token: string, documentId: string) => Promise<WorkComments>;

type Row = Record<string, unknown>;

const SQL = `SELECT thread_id AS "threadId", comment_id AS "commentId", comment_position AS position,
  author_role AS "authorRole", body, anchor, state, created_window AS "createdWindow",
  deleted_window AS "deletedWindow", also, suggestion_text AS "suggestionText", place
  FROM collaboration.list_comments_v3($1)`;

const isRecord = (value: unknown): value is Row =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isHint = (value: unknown): value is number => Number.isSafeInteger(value);

function anchorOf(value: unknown): TextAnchor | undefined {
  if (!isRecord(value)) return undefined;
  const { nodeId, quote, prefix, suffix, startHint, endHint } = value;
  return typeof nodeId === "string" &&
    typeof quote === "string" &&
    typeof prefix === "string" &&
    typeof suffix === "string" &&
    isHint(startHint) &&
    isHint(endHint)
    ? { nodeId: nodeId as TextAnchor["nodeId"], quote, prefix, suffix, startHint, endHint }
    : undefined;
}

/** The title is the work itself, so a comment on it stands as a general one: null. */
function nodeOf(place: unknown): WorkComment["node"] | undefined {
  if (place === null || place === undefined) return null;
  if (!isRecord(place) || typeof place.quote !== "string") return undefined;
  if (place.type === "title") return null;
  return place.type === "node" && typeof place.nodeId === "string"
    ? { nodeId: place.nodeId, quote: place.quote }
    : undefined;
}

function commentOf(row: Row): WorkComment | undefined {
  const { threadId, commentId, position, authorRole, body, state, createdWindow } = row;
  const suggestion = row.suggestionText ?? null;
  const node = nodeOf(row.place);
  const also = row.also ?? [];
  if (
    typeof threadId !== "string" ||
    typeof commentId !== "string" ||
    !isHint(position) ||
    position < 1 ||
    (authorRole !== "student" && authorRole !== "teacher") ||
    // A standing comment has a text and no deletion; a deleted one the reverse.
    (body === null ? row.deletedWindow === null : typeof body !== "string") ||
    (state !== "open" && state !== "answered" && state !== "resolved") ||
    !(createdWindow instanceof Date) ||
    !Number.isFinite(createdWindow.getTime()) ||
    (suggestion !== null && typeof suggestion !== "string") ||
    node === undefined ||
    !Array.isArray(also)
  )
    return undefined;
  const anchors: TextAnchor[] = [];
  for (const value of row.anchor === null ? also : [row.anchor, ...also]) {
    const anchor = anchorOf(value);
    if (anchor === undefined) return undefined;
    anchors.push(anchor);
  }
  return {
    threadId,
    commentId,
    position,
    authorRole,
    body: body as string | null,
    resolved: state === "resolved",
    createdWindow: createdWindow.toISOString(),
    anchors,
    node,
    suggestion,
  };
}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

/** The reader over main's application withActor; the token is only presented, never a parameter. */
export function createWorkCommentsReader(withActor: WithActor): WorkCommentsReader {
  return async (token, documentId) => {
    try {
      const rows = await withWork(
        withActor,
        token,
        documentId,
        async (tx, { id }) => (await tx.query<Row>(SQL, [id])).rows,
      );
      const comments: WorkComment[] = [];
      for (const row of rows) {
        const comment = commentOf(row);
        if (comment === undefined) return { status: "unavailable", reason: "comments_malformed" };
        comments.push(comment);
      }
      return { status: "found", comments };
    } catch (error) {
      const code = codeOf(error);
      if (code === "ZD401") return { status: "unauthenticated" };
      // Who may not read the comments gets the answer of a missing work (C-23).
      if (code === "ZD403") return { status: "not_found" };
      throw error;
    }
  };
}
