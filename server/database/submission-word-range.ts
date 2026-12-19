// IDE-F3-SRV-PREDAJA-BLOK (Daniel 18. 12. 2026, Ductus#2074 c.7837637082):
// what the word range of the third major of the submission
// (submission.submit-third.post) warns with, read before anything is requested.
// One withActor transaction, nothing written:
//
// 1. app.read_submission_word_source (20261224820000): the assignment, the
//    kind and the checkpoint text of the work at the submitted revision, only
//    while it is the current one and only for whoever acts for the work as
//    the submission decides: its own student, and for a team's shared
//    document a current member of its team (the holder after leaving not).
//    No row (a work of someone else, none, a stale revision, revision 0)
//    reads nothing more: the submission itself answers it, as on v2.
// 2. The word range of the current version of the assignment
//    (app.my_assignment_requirements; only for a student of its course).
//
// The checkpoint is the one whose hash is the revision's content hash (the FK
// of evidence.document_checkpoint), the hash record_submission later checks
// against the reconstruction, so the counted text is the submitted text. The
// text never leaves this file: only its word count does (documentWordCount,
// the editor's count; footnotes are not counted). Nothing here is logged.
import { documentWordCount, validateVersionedDocument, type WordRange } from "../domain/index.ts";

import type { WithActor } from "./with-actor.ts";

/**
 * `none`: nothing to check here (no own document at that revision, not a text
 * work, no bound, no range to read); the submission decides alone.
 * `count`: the word count of the submitted revision and the range it is read against.
 * `unreadable`: a bound is set but the body cannot be counted; no warning, a closed code in the log.
 */
export type SubmissionWordRangeRead =
  | { readonly status: "none" }
  | { readonly status: "count"; readonly words: number; readonly range: WordRange }
  | { readonly status: "unreadable" };

export type SubmissionWordRangeReader = (
  token: string,
  input: { readonly documentId: string; readonly revision: number },
) => Promise<SubmissionWordRangeRead>;

export const SOURCE_SQL = `SELECT assignment_id::text AS "assignmentId",
  document_kind AS "documentKind", body
  FROM app.read_submission_word_source($1, $2)`;
export const RANGE_SQL = `SELECT outcome, word_min, word_max
  FROM app.my_assignment_requirements($1::uuid)`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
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
      const source = await tx.query<Record<string, unknown>>(SOURCE_SQL, [
        input.documentId,
        input.revision,
      ]);
      if (source.rows.length === 0) return NONE;
      const row = source.rows.length === 1 ? source.rows[0] : undefined;
      const { documentKind, assignmentId, body } = row ?? {};
      if (
        !KINDS.has(documentKind) ||
        typeof assignmentId !== "string" ||
        !UUID.test(assignmentId) ||
        (body !== null && typeof body !== "string")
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

      const words = wordsOf(body);
      return words === null ? UNREADABLE : { status: "count", words, range: { wordMin, wordMax } };
    });
}
