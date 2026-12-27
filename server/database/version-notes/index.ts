// The student's short note on a named version of her work
// (docs/contracts/version-note-v1.md, ED-POB-54-SRV). The functions of the
// collaboration schema decide on every request who reads and who writes; only
// the session supplies the person and the institution. Every refusal of access,
// an unknown work and a version without a name are one not_found (C-23).
import type { WithActor } from "../index.ts";

type Refusal = {
  readonly status: "unauthenticated" | "not_found" | "invalid" | "unavailable";
};
export type VersionNote = { readonly revision: number; readonly note: string };

export type VersionNotes = {
  /** One page, newest first; `nextBeforeRevision` is null on the last one. */
  list(
    token: string,
    documentId: string,
    beforeRevision: number | null,
  ): Promise<
    | {
        readonly status: "ok";
        readonly notes: readonly VersionNote[];
        readonly nextBeforeRevision: number | null;
      }
    | Refusal
  >;
  /** Writes the note of a named version, or deletes it when `note` is null. */
  set(
    token: string,
    documentId: string,
    revision: number,
    note: string | null,
  ): Promise<{ readonly status: "ok" } | Refusal>;
};

/** The most notes in one page, as the contract. */
export const VERSION_NOTES_PAGE_SIZE = 200;
/** The longest note in code points, as the contract (VERSION_NOTE_MAX) and the table's check. */
export const VERSION_NOTE_LIMIT = 500;

const LIST = "SELECT revision::text, note FROM collaboration.list_version_notes($1, $2, $3)";
const SET = "SELECT collaboration.set_version_note($1, $2, $3) AS kept";
const REVISION = /^[1-9][0-9]{0,15}$/;
/** A control character but the line feed, a bidi control or isolate, or a lone surrogate. */
const REFUSED = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u;

/** The rule of collaboration.is_version_note. */
export function isVersionNote(note: unknown): note is string {
  if (typeof note !== "string" || note.trim() !== note || REFUSED.test(note)) return false;
  const length = [...note].length;
  return length >= 1 && length <= VERSION_NOTE_LIMIT && note.normalize("NFC") === note;
}

function refusal(error: unknown): Refusal {
  try {
    if (error && typeof error === "object" && "code" in error) {
      if (error.code === "ZD401") return { status: "unauthenticated" };
      if (error.code === "ZD403") return { status: "not_found" };
      if (error.code === "ZD422") return { status: "invalid" };
    }
  } catch {
    // An unreadable database error also stays private.
  }
  return { status: "unavailable" };
}

/** The rows as notes below `before`, newest first, or a throw. */
function notesOf(rows: readonly Record<string, unknown>[], before: number | null): VersionNote[] {
  let last = before ?? Infinity;
  return rows.map(({ revision: text, note }) => {
    const revision = typeof text === "string" && REVISION.test(text) ? Number(text) : NaN;
    if (!Number.isSafeInteger(revision) || revision >= last || !isVersionNote(note)) {
      throw new Error("Unexpected version note");
    }
    last = revision;
    return { revision, note };
  });
}

export function createVersionNotes(withActor: WithActor): VersionNotes {
  return {
    async list(token, documentId, beforeRevision) {
      try {
        return await withActor(token, async (tx) => {
          // One row more than a page tells whether there is another.
          const { rows } = await tx.query<Record<string, unknown>>(LIST, [
            documentId,
            beforeRevision,
            VERSION_NOTES_PAGE_SIZE + 1,
          ]);
          if (rows.length > VERSION_NOTES_PAGE_SIZE + 1) throw new Error("Too many version notes");
          const found = notesOf(rows, beforeRevision);
          const notes = found.slice(0, VERSION_NOTES_PAGE_SIZE);
          return {
            status: "ok" as const,
            notes,
            nextBeforeRevision:
              found.length > VERSION_NOTES_PAGE_SIZE ? notes[notes.length - 1]!.revision : null,
          };
        });
      } catch (error) {
        return refusal(error);
      }
    },
    async set(token, documentId, revision, note) {
      if (note !== null && !isVersionNote(note)) return { status: "invalid" };
      try {
        return await withActor(token, async (tx) => {
          const { rows } = await tx.query<Record<string, unknown>>(SET, [
            documentId,
            revision,
            note,
          ]);
          // Throw inside the transaction so an unexpected answer rolls back.
          if (rows.length !== 1 || rows[0]?.kept !== (note !== null)) {
            throw new Error("Unexpected version note result");
          }
          return { status: "ok" as const };
        });
      } catch (error) {
        return refusal(error);
      }
    },
  };
}
