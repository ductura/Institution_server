// SRV-PREDANO-1 (Ductus#2071, LAB-EDITOR c.7667121802): the database port of
// the mentor's private notes beside a paragraph (20261223470000). Each call is
// one withActor transaction over one RPC of schema collaboration; the RPCs
// decide who may (a teacher of the work, and only the author reads the notes).
// The answer is a closed status, never a database message or SQLSTATE: ZD401
// is unauthenticated, ZD403 not_found (one answer for "not yours", "not there"
// and "no relation", C-23), ZD422 invalid, anything else unavailable. A row of
// an unexpected shape is unavailable too. Nothing here reads or writes the work.
// The work is first named by the reference of the request (../work-ref).
import type { ActorTransaction, WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type PrivateNote = {
  /** The node id of the paragraph, a lowercase UUID. */
  readonly paragraphId: string;
  readonly text: string;
  /** When the note was last set, as ISO 8601 UTC with milliseconds. */
  readonly updatedAt: string;
};

/** A removed note: the paragraph with no text and no time. */
export type ClearedNote = {
  readonly paragraphId: string;
  readonly text: null;
  readonly updatedAt: null;
};

export type Refusal = {
  readonly status: "unauthenticated" | "not_found" | "invalid" | "unavailable";
};

export type TeacherPrivateNotes = {
  list(
    token: string,
    documentId: string,
  ): Promise<{ readonly status: "ok"; readonly notes: readonly PrivateNote[] } | Refusal>;
  save(
    token: string,
    documentId: string,
    paragraphId: string,
    text: string | null,
  ): Promise<{ readonly status: "saved"; readonly note: PrivateNote | ClearedNote } | Refusal>;
};

const PARAGRAPH_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const SQL = {
  list: 'SELECT paragraph_id::text AS "paragraphId", body, updated_at AS "updatedAt" FROM collaboration.list_private_notes($1)',
  save: 'SELECT paragraph_id::text AS "paragraphId", body, updated_at AS "updatedAt" FROM collaboration.save_private_note($1, $2::uuid, $3)',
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

function refusal(thrown: unknown): Refusal {
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD422") return { status: "invalid" };
  return { status: "unavailable" };
}

function paragraphOf(row: Record<string, unknown>): string {
  const { paragraphId } = row;
  if (typeof paragraphId !== "string" || !PARAGRAPH_ID.test(paragraphId)) throw new Malformed();
  return paragraphId;
}

function instantOf(value: unknown): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw new Malformed();
  return value.toISOString();
}

function toNote(row: Record<string, unknown>): PrivateNote {
  const paragraphId = paragraphOf(row);
  if (typeof row.body !== "string") throw new Malformed();
  return { paragraphId, text: row.body, updatedAt: instantOf(row.updatedAt) };
}

export function createTeacherPrivateNotes(withActor: WithActor): TeacherPrivateNotes {
  async function run<T>(
    token: string,
    documentId: string,
    fn: (tx: ActorTransaction, workId: string) => Promise<T>,
  ): Promise<T | Refusal> {
    try {
      return await withWork(withActor, token, documentId, (tx, { id }) => fn(tx, id));
    } catch (thrown) {
      return thrown instanceof Malformed ? { status: "unavailable" } : refusal(thrown);
    }
  }
  const rowsOf = async (tx: ActorTransaction, sql: string, params: unknown[]) =>
    (await tx.query<Record<string, unknown>>(sql, params)).rows;

  return {
    list: (token, documentId) =>
      run(token, documentId, async (tx, workId) => {
        const notes = (await rowsOf(tx, SQL.list, [workId])).map(toNote);
        if (new Set(notes.map((note) => note.paragraphId)).size !== notes.length) {
          throw new Malformed();
        }
        return { status: "ok" as const, notes };
      }),
    save: (token, documentId, paragraphId, text) =>
      run(token, documentId, async (tx, workId) => {
        const rows = await rowsOf(tx, SQL.save, [workId, paragraphId, text]);
        if (rows.length !== 1) throw new Malformed();
        const row = rows[0]!;
        if (paragraphOf(row) !== paragraphId) throw new Malformed();
        if (text === null) {
          if (row.body !== null || row.updatedAt !== null) throw new Malformed();
          return { status: "saved" as const, note: { paragraphId, text: null, updatedAt: null } };
        }
        const note = toNote(row);
        if (note.text !== text) throw new Malformed();
        return { status: "saved" as const, note };
      }),
  };
}

// SRV-PREDANO-5: the notes beside a passage of a submitted revision, beside these.
export {
  createTeacherTextNotes,
  TEXT_NOTE_KINDS,
  TEXT_NOTE_STATES,
  type NewTextNote,
  type StoredTextAnchor,
  type StudentTextNote,
  type TeacherTextNotes,
  type TextNote,
  type TextNoteChange,
  type TextNoteKind,
  type TextNoteRefusal,
  type TextNoteState,
} from "./text-notes.ts";
