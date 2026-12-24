// SRV-MOJI-ZADACI-NAPREDAK (Ductus#2063 c.7411124023): the port of
// institution.student_assignment_progress() (20261221630000), how far the
// caller's own work, or the document their present team shares, on each assignment of the caller's open student courses
// is. One withActor transaction: the progress statement (STABLE, nothing
// written), then, for each own text work, the body of its current revision
// through the owner read of the checkpoints (app.read_replay_checkpoints; a
// student's read writes no access log). The body never leaves this file: only
// its word count does (documentWordCount, the editor's count, a reading aid).
// Who asks comes only from the session token.
//
// Every row is checked whole: a row the port cannot vouch for makes the whole
// read unavailable, never a partial list. A body that is missing (cut by a
// submission, a checkpoint not kept) or is not a document of an accepted
// version is a word count the server cannot give: null, never a guess.
import { documentWordCount, validateVersionedDocument } from "../domain/index.ts";

import type { ActorTransaction, WithActor } from "./with-actor.ts";

export type StudentAssignmentProgress = {
  readonly assignmentId: string;
  readonly wordCount: number | null;
  readonly lastEditedAt: string | null;
  readonly hasFeedback: boolean;
  readonly feedbackUnread: boolean;
};

export type StudentAssignmentsProgressRead =
  | { readonly status: "ok"; readonly assignments: readonly StudentAssignmentProgress[] }
  | { readonly status: "unauthenticated" | "unavailable" };

export type StudentAssignmentsProgressReader = (
  token: string,
) => Promise<StudentAssignmentsProgressRead>;

const SQL = `SELECT assignment_id AS "assignmentId", document_kind AS "documentKind",
  document_id AS "documentId", current_revision AS "currentRevision",
  content_hash AS "contentHash", last_edited_at AS "lastEditedAt",
  has_feedback AS "hasFeedback", feedback_unread AS "feedbackUnread"
  FROM institution.student_assignment_progress()
  ORDER BY assignment_id`;
const BODY_SQL = `SELECT body FROM app.read_replay_checkpoints($1, ARRAY[$2]::text[])
  WHERE content_hash = $2`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const KINDS: ReadonlySet<unknown> = new Set(["text", "slides", "spreadsheet"]);

type Row = {
  readonly assignmentId: string;
  readonly documentKind: string;
  readonly work: { readonly documentId: string; readonly contentHash: string } | null;
  readonly lastEditedAt: string | null;
  readonly hasFeedback: boolean;
  readonly feedbackUnread: boolean;
};

function instant(value: unknown): string | null {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) return null;
  const iso = value.toISOString();
  return /^\d{4}-/u.test(iso) ? iso : null;
}

/** A revision number as pg returns a bigint: a decimal string, or a number. */
function revision(value: unknown): boolean {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0;
  return typeof value === "string" && /^(0|[1-9]\d{0,15})$/u.test(value);
}

/** One row as the route reads it, or null when it is not what the function returns. */
function rowOf(row: Readonly<Record<string, unknown>>): Row | null {
  const { assignmentId, documentKind, documentId, contentHash, hasFeedback, feedbackUnread } = row;
  if (
    typeof assignmentId !== "string" ||
    !UUID.test(assignmentId) ||
    !KINDS.has(documentKind) ||
    typeof hasFeedback !== "boolean" ||
    typeof feedbackUnread !== "boolean" ||
    (feedbackUnread && !hasFeedback)
  ) {
    return null;
  }
  const common = {
    assignmentId,
    documentKind: documentKind as string,
    hasFeedback,
    feedbackUnread,
  };
  if (documentId === null) {
    // No work: nothing of a work may be in the row.
    const empty = contentHash === null && row.currentRevision === null && row.lastEditedAt === null;
    return empty && !hasFeedback ? { ...common, work: null, lastEditedAt: null } : null;
  }
  const lastEditedAt = instant(row.lastEditedAt);
  if (
    typeof documentId !== "string" ||
    documentId.length === 0 ||
    documentId.length > 256 ||
    typeof contentHash !== "string" ||
    !HASH.test(contentHash) ||
    !revision(row.currentRevision) ||
    lastEditedAt === null
  ) {
    return null;
  }
  return { ...common, work: { documentId, contentHash }, lastEditedAt };
}

/** The words of the saved body, or null when the body is missing or no document. */
async function wordCountOf(
  tx: ActorTransaction,
  work: { readonly documentId: string; readonly contentHash: string },
): Promise<number | null> {
  const { rows } = await tx.query<{ body?: unknown }>(BODY_SQL, [
    work.documentId,
    work.contentHash,
  ]);
  const body = rows.length === 1 ? rows[0]?.body : undefined;
  if (typeof body !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  const checked = validateVersionedDocument(parsed);
  return checked.ok ? documentWordCount(checked.doc) : null;
}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

export function createStudentAssignmentsProgressReader(
  withActor: WithActor,
): StudentAssignmentsProgressReader {
  return async (token) => {
    try {
      const assignments = await withActor(token, async (tx) => {
        const { rows } = await tx.query<Record<string, unknown>>(SQL);
        const read: StudentAssignmentProgress[] = [];
        const seen = new Set<string>();
        for (const raw of rows) {
          const row = rowOf(raw);
          if (row === null || seen.has(row.assignmentId)) return null;
          seen.add(row.assignmentId);
          const wordCount =
            row.work !== null && row.documentKind === "text"
              ? await wordCountOf(tx, row.work)
              : null;
          read.push({
            assignmentId: row.assignmentId,
            wordCount,
            lastEditedAt: row.lastEditedAt,
            hasFeedback: row.hasFeedback,
            feedbackUnread: row.feedbackUnread,
          });
        }
        return read;
      });
      return assignments === null ? { status: "unavailable" } : { status: "ok", assignments };
    } catch (thrown) {
      return { status: codeOf(thrown) === "ZD401" ? "unauthenticated" : "unavailable" };
    }
  };
}
