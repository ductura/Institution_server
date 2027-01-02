import {
  isSuggestionAnchorAt,
  readSharedSuggestionSnapshot,
  type ActorTransaction,
} from "../../database/index.ts";
import { verifyVersionedDocumentSnapshot } from "../../evidence/index.ts";

import type { ShownState } from "../shown-state/index.ts";
import { writeOnce } from "./request-key.ts";

const LIST = `SELECT thread_id AS "threadId", comment_id AS "commentId",
  comment_position AS position, author_role AS "authorRole", is_own AS "isOwn",
  body, anchor, state, created_window AS "createdWindow", deleted_window AS "deletedWindow",
  revision, kind, confirmed, also, suggestion_id AS "suggestionId", suggestion_text AS "suggestionText",
  suggestion_state AS "suggestionState", place, criterion FROM collaboration.list_comments_v4($1)`;
// INT-15-SRV: every new thread names a revision (the teacher must, the
// student may); the RPC checks that it exists and that the caller may read it.
const CREATE = "SELECT collaboration.create_revision_comment($1, $2, $3::jsonb, $4) AS id";
// ED-D-PRIJEDLOG-SRV (20261221710000): the thread and a suggestion for its
// quote in one call, bound to the live state the anchor was checked on.
const CREATE_WITH_SUGGESTION =
  "SELECT collaboration.create_suggestion_comment($1, $2, $3::jsonb, $4, $5, $6) AS id";
const CREATE_WITH_KIND =
  "SELECT collaboration.create_typed_comment($1, $2, $3::jsonb, $4, $5, $6, $7) AS id";
// OC-40 (20261231210000): one row for the student who owns the work, none for
// its teacher; then the student's own way to resolve.
const OWN_THREAD =
  'SELECT document_id AS "documentId", explained, anchors FROM collaboration.own_thread_to_resolve($1)';
const RESOLVE_OWN = "SELECT collaboration.resolve_own_thread($1, $2)";
export const ACTS = {
  create: {
    keys: ["documentId", "body", "anchor"],
    optional: ["revision", "suggestion", "kind", "requestKey"],
  },
  reply: {
    keys: ["threadId", "body"],
    optional: ["requestKey"],
    sql: "SELECT collaboration.reply_comment($1, $2) AS id",
  },
  resolve: { keys: ["threadId"], sql: "SELECT collaboration.resolve_thread($1)" },
  reopen: { keys: ["threadId"], sql: "SELECT collaboration.reopen_thread($1)" },
  delete: { keys: ["commentId"], sql: "SELECT collaboration.delete_comment($1)" },
  list: { keys: ["documentId"], sql: LIST },
} as const;
export type Action = keyof typeof ACTS;

export type Anchor = {
  nodeId: string;
  quote: string;
  prefix: string;
  suffix: string;
  startHint: number;
  endHint: number;
};
type Answer = { status: 200; body: unknown } | { status: 204 | 409 | 422 | 503 };

export type VerifiedSnapshot = Extract<
  Awaited<ReturnType<typeof verifyVersionedDocumentSnapshot>>,
  { ok: true }
>;

/** The UTF-16 text the client anchors to. Labels and other atoms have no offsets. */
function anchorText(document: VerifiedSnapshot["document"], nodeId: string): string | undefined {
  for (const node of document.nodes) {
    const block =
      node.type === "box"
        ? node.children.find((child) => child.id === nodeId)
        : node.id === nodeId && "children" in node
          ? node
          : undefined;
    if (block !== undefined) {
      return block.children.map((child) => (child.type === "text" ? child.text : "")).join("");
    }
  }
  return undefined;
}

/** The verified text the teacher reads now: the submitted revision when one exists. */
export async function readShownText(
  tx: ActorTransaction,
  documentId: unknown,
): Promise<
  { document: VerifiedSnapshot["document"]; sha256: string } | { status: 409 } | { status: 503 }
> {
  // This RPC checks the same relationship as create_comment and selects the
  // submitted revision when one exists. It records the teacher's access.
  const { rows } = await tx.query(
    "SELECT outcome, content_hash AS hash, body FROM collaboration.read_live_state($1, NULL)",
    [documentId],
  );
  const row = rows.length === 1 ? rows[0] : undefined;
  if (row?.outcome === "empty") return { status: 409 };
  if ((row?.outcome !== "state" && row?.outcome !== "submitted") || typeof row.body !== "string") {
    return { status: 503 };
  }
  const snapshot = await verifyVersionedDocumentSnapshot(Buffer.from(row.body, "utf8"));
  if (!snapshot.ok || snapshot.sha256 !== row.hash) return { status: 503 };
  return { document: snapshot.document, sha256: snapshot.sha256 };
}

/** 200 when the anchor selects its quote exactly in the current text; also for a further place (comment-place). */
export async function checkAnchor(
  tx: ActorTransaction,
  documentId: unknown,
  anchor: Anchor,
): Promise<200 | 409 | 422 | 503> {
  return (await checkAnchorAt(tx, documentId, anchor)).status;
}

/** checkAnchor, with the hash of the live state the anchor was checked on when it is 200. */
async function checkAnchorAt(
  tx: ActorTransaction,
  documentId: unknown,
  anchor: Anchor,
): Promise<{ status: 200; hash: string; canSuggest: boolean } | { status: 409 | 422 | 503 }> {
  const { startHint: start, endHint: end, quote, prefix, suffix } = anchor;
  if (end - start !== quote.length) return { status: 422 };
  const snapshot = await readShownText(tx, documentId);
  if (!("document" in snapshot)) return snapshot;
  const text = anchorText(snapshot.document, anchor.nodeId);
  if (text === undefined) return { status: 409 };
  // Hints are UTF-16 offsets. For a new comment the selection must still be
  // exact. After storage, clients can relocate the anchor as the text evolves.
  return text.slice(start, end) === quote &&
    text.slice(0, start).endsWith(prefix) &&
    text.startsWith(suffix, end)
    ? {
        status: 200,
        hash: snapshot.sha256,
        canSuggest: isSuggestionAnchorAt(snapshot.document, anchor),
      }
    : { status: 409 };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const WORK_OF_TEACHER =
  'SELECT assignment_id::text AS "assignmentId", student_id::text AS "studentId" FROM app.teacher_work_get($1)';
const HISTORY_OF_TEACHER =
  "SELECT kind, revision::text AS revision FROM app.teacher_submission_history($1::uuid, $2::uuid)";
// Courses first, then mentorships, the two readers my-assignment-work.ts joins.
const WORK_OF_STUDENT = [
  'SELECT assignment_id::text AS "assignmentId" FROM app.student_workspace() WHERE document_id = $1',
  'SELECT assignment_id::text AS "assignmentId" FROM app.student_mentored_workspace() WHERE document_id = $1',
] as const;
const HISTORY_OF_STUDENT =
  "SELECT kind, revision::text AS revision FROM app.my_submission_history($1::uuid)";

/**
 * ED-KOM-OBAVEZNO-KRUG (D43, D53): the revisions handed in for the work, from
 * existing RPCs only (no migration, no access-log write): for a teacher
 * app.teacher_work_get names the assignment and student and
 * app.teacher_submission_history lists them; for the owning student
 * app.student_workspace, or for a mentored work app.student_mentored_workspace
 * (as my-assignment-work.ts), names the assignment and app.my_submission_history
 * lists them. A submission counts once handed in, also when it was later
 * withdrawn (kind withdrawal rows name the same revision), as the review round
 * of comment-delay does. null when neither reader knows the work (the round is
 * then unknown); undefined when a row cannot be vouched for.
 */
async function submittedRevisions(
  tx: ActorTransaction,
  documentId: unknown,
): Promise<number[] | null | undefined> {
  const teacher = (await tx.query(WORK_OF_TEACHER, [documentId])).rows;
  let history;
  if (teacher.length === 1) {
    const { assignmentId, studentId } = teacher[0]!;
    if (typeof assignmentId !== "string" || !UUID.test(assignmentId)) return undefined;
    if (typeof studentId !== "string" || !UUID.test(studentId)) return undefined;
    history = (await tx.query(HISTORY_OF_TEACHER, [assignmentId, studentId])).rows;
  } else if (teacher.length === 0) {
    let student: Record<string, unknown>[] = [];
    for (const sql of WORK_OF_STUDENT) {
      student = (await tx.query(sql, [documentId])).rows;
      if (student.length > 0) break;
    }
    if (student.length === 0) return null;
    const assignmentId = student[0]!.assignmentId;
    if (student.length !== 1 || typeof assignmentId !== "string" || !UUID.test(assignmentId)) {
      return undefined;
    }
    history = (await tx.query(HISTORY_OF_STUDENT, [assignmentId])).rows;
  } else {
    return undefined;
  }
  const found = new Set<number>();
  for (const event of history) {
    const revision = typeof event.revision === "string" ? Number(event.revision) : NaN;
    if (
      (event.kind !== "submission" && event.kind !== "withdrawal") ||
      !Number.isSafeInteger(revision) ||
      revision < 1
    ) {
      return undefined;
    }
    if (event.kind === "submission") found.add(revision);
  }
  return [...found];
}

const iso = (value: unknown) =>
  value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString() : value;

const REPLY_WITH_KEY = "SELECT collaboration.reply_comment_with_key($1, $2::uuid, $3) AS id";

async function createThread(
  tx: ActorTransaction,
  input: Record<string, unknown>,
  shown: ShownState | undefined,
): Promise<Answer> {
  const { documentId, body, anchor } = input;
  const revision = input.revision ?? null;
  if (input.kind !== undefined && revision === null) return { status: 422 };
  let hash: string | undefined;
  let canSuggest = false;
  if (anchor !== null) {
    const checked = await checkAnchorAt(tx, documentId, anchor as Anchor);
    if (checked.status !== 200) return { status: checked.status };
    hash = checked.hash;
    canSuggest = checked.canSuggest;
  }
  const params = [documentId, body, anchor === null ? null : JSON.stringify(anchor), revision];
  // The contract allows a suggestion only with an anchor; an empty text is one.
  if (input.suggestion !== undefined) {
    if (hash === undefined) return { status: 422 };
    // The exact selection must be replaceable without consuming inline atoms.
    if (!canSuggest) return { status: 409 };
  }
  if (shown) {
    // Validate the same bytes as the anchor. Then lock the current pair until
    // the write commits, including general comments and typed suggestions.
    if (hash !== undefined && hash !== shown.hash) return { status: 409 };
    const { rows } = await tx.query(
      "SELECT collaboration.guard_shown_comment($1, $2, $3, $4) AS matched",
      [documentId, revision, shown.submitted, shown.hash],
    );
    if (rows.length !== 1 || rows[0]?.matched !== true) return { status: 503 };
  }
  if (input.kind !== undefined) {
    const { rows } = await tx.query(CREATE_WITH_KIND, [
      ...params,
      input.kind,
      input.suggestion ?? null,
      input.suggestion === undefined ? null : hash,
    ]);
    return { status: 200, body: rows[0] };
  }
  if (input.suggestion !== undefined) {
    const { rows } = await tx.query(CREATE_WITH_SUGGESTION, [...params, input.suggestion, hash]);
    return { status: 200, body: rows[0] };
  }
  const { rows } = await tx.query(CREATE, params);
  return { status: 200, body: rows[0] };
}

/** ARH-S9b: a refused creation has to throw, so the transaction gives the key back. */
async function createKeyedThread(
  tx: ActorTransaction,
  input: Record<string, unknown>,
  shown: ShownState | undefined,
): Promise<Answer> {
  const keyed = input as { documentId: string; requestKey: string };
  const body = await writeOnce(tx, "collaboration.comments.create", keyed, async () => {
    const answer = await createThread(tx, input, shown);
    if (answer.status !== 200) {
      throw Object.assign(new Error("comment refused"), { code: `ZD${answer.status}` });
    }
    return answer.body as { id: string };
  });
  return { status: 200, body };
}

/**
 * OC-40: the marked text changed when no anchored quote stands in its block any
 * more. A comment on the whole work, its title or a node has no anchor, and a
 * work without a saved text shows no change: both need the student's word.
 */
async function markedTextChanged(
  tx: ActorTransaction,
  documentId: unknown,
  anchors: readonly Anchor[],
): Promise<boolean | undefined> {
  if (anchors.length === 0) return false;
  const shown = await readShownText(tx, documentId);
  if (!("document" in shown)) return shown.status === 409 ? false : undefined;
  return anchors.every(
    ({ nodeId, quote }) => !(anchorText(shown.document, nodeId)?.includes(quote) ?? false),
  );
}

/** The teacher resolves as before; the student only after a change of the marked text or with a reply. */
async function resolveThread(tx: ActorTransaction, threadId: unknown): Promise<Answer> {
  const { rows } = await tx.query(OWN_THREAD, [threadId]);
  const own = rows[0];
  if (own === undefined) {
    await tx.query(ACTS.resolve.sql, [threadId]);
    return { status: 204 };
  }
  const changed =
    own.explained === true
      ? false
      : await markedTextChanged(tx, own.documentId, own.anchors as readonly Anchor[]);
  if (changed === undefined) return { status: 503 };
  await tx.query(RESOLVE_OWN, [threadId, changed]);
  return { status: 204 };
}

async function createSharedThread(
  tx: ActorTransaction,
  input: Record<string, unknown>,
  hash: string,
): Promise<Answer> {
  const { documentId, revision, anchor, suggestion } = input;
  if (
    typeof documentId !== "string" ||
    typeof revision !== "number" ||
    typeof suggestion !== "string" ||
    !anchor
  )
    return { status: 422 };
  const snapshot = await readSharedSuggestionSnapshot(tx, documentId, revision);
  if (
    snapshot === undefined ||
    snapshot.hash !== hash ||
    !isSuggestionAnchorAt(snapshot.document, anchor as Anchor)
  )
    return { status: 409 };
  const write = async () => {
    const { rows } = await tx.query<{ id: string }>(
      "SELECT collaboration.create_shared_suggestion_comment($1,$2,$3::jsonb,$4,$5,$6,$7) AS id",
      [
        documentId,
        input.body,
        JSON.stringify(anchor),
        revision,
        suggestion,
        hash,
        input.kind ?? null,
      ],
    );
    const id = rows.length === 1 ? rows[0]?.id : undefined;
    if (typeof id !== "string" || !UUID.test(id))
      throw new Error("malformed shared suggestion comment");
    return { id };
  };
  const key = input.requestKey;
  const keyed = { ...input, documentId, requestKey: key as string, sharedHash: hash };
  return {
    status: 200,
    body:
      typeof key === "string"
        ? await writeOnce(tx, "collaboration.comments.create", keyed, write)
        : await write(),
  };
}

export async function execute(
  tx: ActorTransaction,
  action: Action,
  input: Record<string, unknown>,
  shown?: ShownState | { shared: true; hash: string },
): Promise<Answer> {
  if (action === "create") {
    if (shown !== undefined && "shared" in shown) return createSharedThread(tx, input, shown.hash);
    return input.requestKey === undefined
      ? createThread(tx, input, shown)
      : createKeyedThread(tx, input, shown);
  }
  if (action === "reply" && input.requestKey !== undefined) {
    const { rows } = await tx.query(REPLY_WITH_KEY, [
      input.threadId,
      String(input.requestKey).toLowerCase(),
      input.body,
    ]);
    return { status: 200, body: rows[0] };
  }
  if (action === "resolve") return resolveThread(tx, input.threadId);
  const { keys, sql } = ACTS[action];
  const { rows } = await tx.query(
    sql,
    keys.map((key) => input[key]),
  );
  if (action === "list") {
    const submitted = rows.some((row) => row.revision !== null)
      ? await submittedRevisions(tx, input.documentId)
      : null;
    if (submitted === undefined) return { status: 503 };
    const comments = rows.map(({ suggestionId, suggestionText, suggestionState, ...row }) => {
      // bigint arrives as a string; the contract bounds it to a safe integer.
      const revision = row.revision === null ? null : Number(row.revision);
      return {
        ...row,
        createdWindow: iso(row.createdWindow),
        deletedWindow: iso(row.deletedWindow),
        revision,
        // D53: 1 + the submissions below the thread's revision; null when unknown.
        round:
          revision === null || submitted === null
            ? null
            : 1 + submitted.filter((s) => s < revision).length,
        // D43, D62: derived from the kind, never stored.
        mandatory: row.kind === "must",
        // D47: the teacher confirmed the resolution (20261221500000); a missing value is not.
        confirmed: row.confirmed === true,
        // D56: the further places of the thread (20261221520000), on the opening comment.
        also: Array.isArray(row.also) ? row.also : [],
        // ED-OGL-18-MJESTO-SRV (20261227280000): the title or the node the
        // thread stands on, on the opening comment; its anchor is then null.
        place: row.place ?? null,
        // OC-22 (20270102030000): the linked rubric criterion, on the opening
        // comment; null for a student who does not read it in the rubric.
        criterion: row.criterion ?? null,
        // ED-D-PRIJEDLOG-SRV (20261221710000): the suggestion written with the
        // thread, on the opening comment; also after the student decided it.
        suggestion:
          suggestionId === null || suggestionId === undefined
            ? null
            : { suggestionId, text: suggestionText, state: suggestionState },
      };
    });
    return { status: 200, body: { comments } };
  }
  return action === "reply" ? { status: 200, body: rows[0] } : { status: 204 };
}
