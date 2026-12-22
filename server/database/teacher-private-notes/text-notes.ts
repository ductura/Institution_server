// SRV-PREDANO-5 (Ductus#2071, LAB-EDITOR c.7667436658): the database port of
// the notes beside a passage of a submitted revision (20261223730000), beside
// the private notes of SRV-PREDANO-1. Each call is one withActor transaction
// over one RPC of schema collaboration; the RPCs decide who may (a teacher of
// the work for their own notes, the student of the work for the confirmed
// feedback notes only). The answer is a closed status, never a database message
// or SQLSTATE: ZD401 is unauthenticated, ZD403 not_found (one answer for "not
// yours", "not there" and "no relation", C-23), ZD409 conflict, ZD422 invalid,
// anything else unavailable. A row of an unexpected shape is unavailable too:
// a personal note or a draft in the student's read is never passed on.
// The work is first named by the reference of the request (../work-ref).
import type { ActorTransaction, WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export const TEXT_NOTE_KINDS = ["personal", "must", "sugg", "praise"] as const;
export type TextNoteKind = (typeof TEXT_NOTE_KINDS)[number];
export const TEXT_NOTE_STATES = ["draft", "confirmed"] as const;
export type TextNoteState = (typeof TEXT_NOTE_STATES)[number];

/** A text anchor as stored; its quote was checked against the revision when written. */
export type StoredTextAnchor = {
  readonly nodeId: string;
  readonly quote: string;
  readonly prefix: string;
  readonly suffix: string;
  readonly startHint: number;
  readonly endHint: number;
};

export type TextNote = {
  readonly id: string;
  readonly revision: number;
  readonly kind: TextNoteKind;
  readonly state: TextNoteState;
  readonly anchor: StoredTextAnchor;
  readonly text: string;
  readonly rev: number;
  /** ISO 8601 UTC with milliseconds. */
  readonly createdAt: string;
  readonly updatedAt: string;
};

/** What the student of the work is given: confirmed, of a feedback kind, no author. */
export type StudentTextNote = {
  readonly id: string;
  readonly kind: Exclude<TextNoteKind, "personal">;
  readonly anchor: StoredTextAnchor;
  readonly text: string;
  readonly updatedAt: string;
};

export type TextNoteRefusal = {
  readonly status: "unauthenticated" | "not_found" | "invalid" | "conflict" | "unavailable";
};

export type NewTextNote = {
  readonly kind: TextNoteKind;
  readonly state: TextNoteState;
  readonly anchor: StoredTextAnchor;
  readonly text: string;
};

/** A change of a note: null keeps the field. */
export type TextNoteChange = {
  readonly rev: number;
  readonly kind: TextNoteKind | null;
  readonly state: TextNoteState | null;
  readonly text: string | null;
};

export type TeacherTextNotes = {
  list(
    token: string,
    documentId: string,
    revision: number,
  ): Promise<{ readonly status: "ok"; readonly notes: readonly TextNote[] } | TextNoteRefusal>;
  create(
    token: string,
    documentId: string,
    revision: number,
    note: NewTextNote,
  ): Promise<{ readonly status: "created"; readonly note: TextNote } | TextNoteRefusal>;
  update(
    token: string,
    documentId: string,
    noteId: string,
    change: TextNoteChange,
  ): Promise<{ readonly status: "updated"; readonly note: TextNote } | TextNoteRefusal>;
  remove(
    token: string,
    documentId: string,
    noteId: string,
  ): Promise<{ readonly status: "removed" } | TextNoteRefusal>;
  listForStudent(
    token: string,
    documentId: string,
    revision: number,
  ): Promise<
    { readonly status: "ok"; readonly notes: readonly StudentTextNote[] } | TextNoteRefusal
  >;
};

const COLUMNS =
  'id::text AS id, revision::text AS revision, kind, state, anchor, body, rev, created_at AS "createdAt", updated_at AS "updatedAt"';
const SQL = {
  list: `SELECT ${COLUMNS} FROM collaboration.list_text_notes($1, $2::bigint)`,
  create: `SELECT ${COLUMNS} FROM collaboration.create_text_note($1, $2::bigint, $3, $4, $5::jsonb, $6)`,
  update: `SELECT ${COLUMNS} FROM collaboration.update_text_note($1, $2::uuid, $3::integer, $4, $5, $6)`,
  remove: "SELECT 1 FROM collaboration.delete_text_note($1, $2::uuid)",
  student:
    'SELECT id::text AS id, kind, anchor, body, updated_at AS "updatedAt" FROM collaboration.list_student_text_notes($1, $2::bigint)',
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ANCHOR_KEYS = ["endHint", "nodeId", "prefix", "quote", "startHint", "suffix"].join();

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

function refusal(thrown: unknown): TextNoteRefusal {
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD409") return { status: "conflict" };
  if (code === "ZD422") return { status: "invalid" };
  return { status: "unavailable" };
}

function idOf(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value)) throw new Malformed();
  return value;
}

function instantOf(value: unknown): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw new Malformed();
  return value.toISOString();
}

function textOf(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw new Malformed();
  return value;
}

function anchorOf(value: unknown): StoredTextAnchor {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Malformed();
  const anchor = value as Record<string, unknown>;
  if (Object.keys(anchor).sort().join() !== ANCHOR_KEYS) throw new Malformed();
  const { nodeId, quote, prefix, suffix, startHint, endHint } = anchor;
  if (
    typeof nodeId !== "string" ||
    typeof quote !== "string" ||
    typeof prefix !== "string" ||
    typeof suffix !== "string" ||
    !Number.isSafeInteger(startHint) ||
    !Number.isSafeInteger(endHint)
  ) {
    throw new Malformed();
  }
  return {
    nodeId,
    quote,
    prefix,
    suffix,
    startHint: startHint as number,
    endHint: endHint as number,
  };
}

function oneOf<T extends string>(values: readonly T[], value: unknown): T {
  if (typeof value !== "string" || !(values as readonly string[]).includes(value))
    throw new Malformed();
  return value as T;
}

function toNote(row: Record<string, unknown>): TextNote {
  const revision = Number(row.revision);
  if (typeof row.revision !== "string" || !Number.isSafeInteger(revision) || revision < 1)
    throw new Malformed();
  if (!Number.isSafeInteger(row.rev) || (row.rev as number) < 1) throw new Malformed();
  return {
    id: idOf(row.id),
    revision,
    kind: oneOf(TEXT_NOTE_KINDS, row.kind),
    state: oneOf(TEXT_NOTE_STATES, row.state),
    anchor: anchorOf(row.anchor),
    text: textOf(row.body),
    rev: row.rev as number,
    createdAt: instantOf(row.createdAt),
    updatedAt: instantOf(row.updatedAt),
  };
}

/** A personal note in the student's read is a broken database, never something to pass on. */
function toStudentNote(row: Record<string, unknown>): StudentTextNote {
  return {
    id: idOf(row.id),
    kind: oneOf(["must", "sugg", "praise"] as const, row.kind),
    anchor: anchorOf(row.anchor),
    text: textOf(row.body),
    updatedAt: instantOf(row.updatedAt),
  };
}

export function createTeacherTextNotes(withActor: WithActor): TeacherTextNotes {
  async function run<T>(
    token: string,
    documentId: string,
    fn: (tx: ActorTransaction, workId: string) => Promise<T>,
  ): Promise<T | TextNoteRefusal> {
    try {
      return await withWork(withActor, token, documentId, (tx, { id }) => fn(tx, id));
    } catch (thrown) {
      return thrown instanceof Malformed ? { status: "unavailable" } : refusal(thrown);
    }
  }
  const rowsOf = async (tx: ActorTransaction, sql: string, params: unknown[]) =>
    (await tx.query<Record<string, unknown>>(sql, params)).rows;
  const single = (rows: Record<string, unknown>[]) => {
    if (rows.length !== 1) throw new Malformed();
    return toNote(rows[0]!);
  };

  return {
    list: (token, documentId, revision) =>
      run(token, documentId, async (tx, workId) => {
        const notes = (await rowsOf(tx, SQL.list, [workId, String(revision)])).map(toNote);
        if (notes.some((note) => note.revision !== revision)) throw new Malformed();
        return { status: "ok" as const, notes };
      }),
    create: (token, documentId, revision, { kind, state, anchor, text }) =>
      run(token, documentId, async (tx, workId) => {
        const note = single(
          await rowsOf(tx, SQL.create, [
            workId,
            String(revision),
            kind,
            state,
            JSON.stringify(anchor),
            text,
          ]),
        );
        if (note.revision !== revision || note.text !== text || note.rev !== 1)
          throw new Malformed();
        return { status: "created" as const, note };
      }),
    update: (token, documentId, noteId, { rev, kind, state, text }) =>
      run(token, documentId, async (tx, workId) => {
        const note = single(await rowsOf(tx, SQL.update, [workId, noteId, rev, kind, state, text]));
        if (note.id !== noteId || note.rev !== rev + 1) throw new Malformed();
        return { status: "updated" as const, note };
      }),
    remove: (token, documentId, noteId) =>
      run(token, documentId, async (tx, workId) => {
        await rowsOf(tx, SQL.remove, [workId, noteId]);
        return { status: "removed" as const };
      }),
    listForStudent: (token, documentId, revision) =>
      run(token, documentId, async (tx, workId) => ({
        status: "ok" as const,
        notes: (await rowsOf(tx, SQL.student, [workId, String(revision)])).map(toStudentNote),
      })),
  };
}
