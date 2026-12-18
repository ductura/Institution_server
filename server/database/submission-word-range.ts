// IDE-F3-SRV-PREDAJA-BLOK (Daniel 17. 12. 2026, Ductus#2074 c.7807481355):
// what the word range of the third major of the submission
// (submission.submit-third.post) needs, read before anything is requested.
// One withActor transaction, nothing written:
//
// 1. The caller's own document at the submitted revision: the row of
//    evidence.document joined to its evidence.project, both under their RLS
//    and both filtered to the caller (principal_id = app.current_user_id()).
//    No row (a document of someone else, none, a stale revision, revision 0)
//    reads nothing more: the submission itself answers it, as on v2.
// 2. The word range of the current version of the assignment
//    (app.my_assignment_requirements; only for a student of its course).
// 3. Only when a bound is set: the body of that revision through the owner's
//    read of the checkpoints (app.read_replay_checkpoints; an owner's read
//    writes no access log). Its hash is the revision's content hash (the FK of
//    evidence.document_checkpoint), the hash record_submission later checks
//    against the reconstruction, so the counted text is the submitted text.
//
// The body never leaves this file: only its word count does
// (documentWordCount, the editor's count; footnotes are not counted). Nothing
// here is logged.
import { documentWordCount, validateVersionedDocument, type WordRange } from "../domain/index.ts";

import type { WithActor } from "./with-actor.ts";

/**
 * `none`: nothing to check here (no own document at that revision, not a text
 * work, no bound, no range to read); the submission decides alone.
 * `count`: the word count of the submitted revision and the range it must meet.
 * `unreadable`: a bound is set but the body cannot be counted; never a pass.
 */
export type SubmissionWordRangeRead =
  | { readonly status: "none" }
  | { readonly status: "count"; readonly words: number; readonly range: WordRange }
  | { readonly status: "unreadable" };

export type SubmissionWordRangeReader = (
  token: string,
  input: { readonly documentId: string; readonly revision: number },
) => Promise<SubmissionWordRangeRead>;

export const OWN_DOCUMENT_AT_REVISION_SQL = `SELECT d.document_kind AS "documentKind",
  d.current_content_hash AS "contentHash", p.assignment_id::text AS "assignmentId"
  FROM evidence.document d
  JOIN evidence.project p
    ON p.id = d.project_id AND p.institution_id = d.institution_id AND p.principal_id = d.principal_id
 WHERE d.id = $1 AND d.current_revision = $2
   AND d.principal_id = app.current_user_id()
   AND d.institution_id = app.current_institution_id()`;
export const RANGE_SQL = `SELECT outcome, word_min, word_max
  FROM app.my_assignment_requirements($1::uuid)`;
export const BODY_SQL = `SELECT body FROM app.read_replay_checkpoints($1, ARRAY[$2]::text[])
  WHERE content_hash = $2`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const HASH = /^[0-9a-f]{64}$/u;
const KINDS: ReadonlySet<unknown> = new Set(["text", "slides", "spreadsheet"]);

const NONE = { status: "none" } as const;
const UNREADABLE = { status: "unreadable" } as const;

/** A bound as the database keeps it: a whole number from 1, null for none; undefined when neither. */
function boundOf(value: unknown): number | null | undefined {
  if (value === null) return null;
  return Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 1_000_000
    ? (value as number)
    : undefined;
}

function invalid(): never {
  throw new Error("Invalid submission word range response");
}

/** The count of a checkpoint body, or null when it is not a document of an accepted version. */
function wordsOf(body: unknown): number | null {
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

/**
 * The reader over main's withActor. A database error (ZD401 for a session
 * that is gone too) and a row the reader cannot vouch for are thrown: the
 * caller answers them as an unavailable request, never as a pass.
 */
export function createSubmissionWordRangeReader(withActor: WithActor): SubmissionWordRangeReader {
  return (token, input) =>
    withActor(token, async (tx) => {
      const own = await tx.query<Record<string, unknown>>(OWN_DOCUMENT_AT_REVISION_SQL, [
        input.documentId,
        input.revision,
      ]);
      if (own.rows.length === 0) return NONE;
      const row = own.rows.length === 1 ? own.rows[0] : undefined;
      const { documentKind, contentHash, assignmentId } = row ?? {};
      if (
        !KINDS.has(documentKind) ||
        typeof contentHash !== "string" ||
        !HASH.test(contentHash) ||
        typeof assignmentId !== "string" ||
        !UUID.test(assignmentId)
      ) {
        invalid();
      }
      // Slides and spreadsheets have no word count of the editor.
      if (documentKind !== "text") return NONE;

      const range = await tx.query<Record<string, unknown>>(RANGE_SQL, [assignmentId]);
      const found = range.rows.length === 1 ? range.rows[0] : undefined;
      if (found === undefined) invalid();
      if (found.outcome === "not_found") return NONE;
      const [wordMin, wordMax] = [boundOf(found.word_min), boundOf(found.word_max)];
      if (found.outcome !== "found" || wordMin === undefined || wordMax === undefined) invalid();
      if (wordMin !== null && wordMax !== null && wordMin > wordMax) invalid();
      if (wordMin === null && wordMax === null) return NONE;

      const { rows } = await tx.query<{ body?: unknown }>(BODY_SQL, [
        input.documentId,
        contentHash,
      ]);
      const words = rows.length === 1 ? wordsOf(rows[0]?.body) : null;
      return words === null ? UNREADABLE : { status: "count", words, range: { wordMin, wordMax } };
    });
}
