// SRV-8B (Ductus#2051, D-130): the database port of the mentor's working
// records, private notes on a student's work and saved comment templates
// (20261121120000). Each call is one withActor transaction over one RPC of
// schema collaboration; the RPCs decide who may (the teacher of the work for
// notes, a confirmed teacher for a new template) and only ever return the
// caller's own rows, but for the shared entries below. A note is never part of a view of the work: nothing here
// reads or writes the document, and the student has no call that reaches a
// note. The answer is a closed status, never a database message or SQLSTATE:
// ZD401 is unauthenticated, ZD403 not_found (one answer for "not yours",
// "not there" and "no relation", C-23), ZD422 invalid, anything else
// unavailable. A row of an unexpected shape is unavailable too.
//
// SRV-BILJESKE-RAD (20261223760000): a note also stands on a paragraph or a
// comment thread of the work; notes are written and listed through the _v2
// RPCs, which keep every rule above and decide whether the thread is one of
// the work the caller can see (one answer, invalid, for every other thread).
//
// R-3 (20261231235000): a note also stands on one step of the replay. Such a
// note is written by its own RPC; the list reads every kind of place.
//
// ARH-E7 (20261226450000): an entry of the comment bank may be shared with one
// course. The list then also holds the entries that other teachers share with
// a course the caller teaches now (mine false, never whose they are); only the
// owner changes or removes an entry. A course the caller does not teach is
// course_not_taught (ZD404), the same as one that is not there.
import type { ActorTransaction, WithActor } from "./with-actor.ts";
import { withWork } from "./work-ref/index.ts";

export const TEMPLATE_KINDS = ["must", "sugg", "q", "praise"] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];
/** NTE-BAN-1-SRV: what an entry of the bank is about; null for none. */
export const TEMPLATE_CATEGORIES = ["structure", "citation", "language", "content"] as const;
export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number];

export type TeacherNote = {
  readonly noteId: string;
  readonly body: string;
  /** The text anchor as stored; null for none. */
  readonly anchor: Readonly<Record<string, unknown>> | null;
  /** The node id of the paragraph; null for none. */
  readonly paragraphId: string | null;
  /** The comment thread; null for none. */
  readonly threadId: string | null;
  /** The step of the replay by its event id; null for none. All four null: the work as a whole. */
  readonly eventId: string | null;
  readonly createdAt: string;
};
/** Where else a note stands: a paragraph, a comment thread or a step of the replay, at most one. */
export type NotePlace = {
  readonly paragraphId?: string | null;
  readonly threadId?: string | null;
  readonly eventId?: string | null;
};
export type CommentTemplate = {
  readonly templateId: string;
  readonly kind: TemplateKind;
  readonly body: string;
  /** A short label of the teacher's (SRV-V17-BANK-EDIT); null for none. */
  readonly label: string | null;
  readonly category: TemplateCategory | null;
  readonly createdAt: string;
};
/** An entry of the bank read with the shared ones (ARH-E7-SRV). */
export type BankTemplate = CommentTemplate & {
  /** The course the entry is shared with; null for a private one. */
  readonly sharedCourseId: string | null;
  /** False for an entry another teacher shares with the caller. */
  readonly mine: boolean;
};

export type Refusal = {
  readonly status: "unauthenticated" | "not_found" | "invalid" | "unavailable";
};
/** A template can also name a course the caller does not teach, or one that is not there. */
export type TemplateRefusal = Refusal | { readonly status: "course_not_taught" };
export type Created = {
  readonly status: "created";
  readonly id: string;
  readonly createdAt: string;
};
export type Listed<T> = { readonly status: "ok"; readonly items: readonly T[] };
export type Deleted = { readonly status: "deleted" };
export type Updated = { readonly status: "updated" };

export type TeacherNotes = {
  createNote(
    token: string,
    documentId: string,
    body: string,
    anchor: Readonly<Record<string, unknown>> | null,
    place?: NotePlace,
  ): Promise<Created | Refusal>;
  listNotes(token: string, documentId: string): Promise<Listed<TeacherNote> | Refusal>;
  deleteNote(token: string, noteId: string): Promise<Deleted | Refusal>;
  createTemplate(
    token: string,
    body: string,
    kind: TemplateKind,
    label?: string | null,
    category?: TemplateCategory | null,
    sharedCourseId?: string | null,
  ): Promise<Created | TemplateRefusal>;
  /**
   * Replaces text, kind, label and category of the caller's own entry;
   * another's and a missing one are not_found. Without sharedCourseId the
   * sharing stays as it is; null removes it.
   */
  updateTemplate(
    token: string,
    templateId: string,
    body: string,
    kind: TemplateKind,
    label: string | null,
    category: TemplateCategory | null,
    sharedCourseId?: string | null,
  ): Promise<Updated | TemplateRefusal>;
  /** The caller's own entries alone. */
  listTemplates(token: string): Promise<Listed<CommentTemplate> | Refusal>;
  /** The own entries and the ones co-teachers share with a course the caller teaches. */
  listBank(token: string): Promise<Listed<BankTemplate> | Refusal>;
  deleteTemplate(token: string, templateId: string): Promise<Deleted | Refusal>;
};

const SQL = {
  createNote:
    'SELECT note_id AS id, created_at AS "createdAt" FROM collaboration.create_teacher_note_v2($1, $2, $3::jsonb, $4::uuid, $5::uuid)',
  createStepNote:
    'SELECT note_id AS id, created_at AS "createdAt" FROM collaboration.create_teacher_step_note($1, $2, $3)',
  listNotes:
    'SELECT note_id AS "noteId", body, anchor, paragraph_id AS "paragraphId", thread_id AS "threadId", event_id AS "eventId", created_at AS "createdAt" FROM collaboration.list_teacher_notes_v3($1)',
  deleteNote: "SELECT collaboration.delete_teacher_note($1::uuid)",
  createTemplate:
    'SELECT template_id AS id, created_at AS "createdAt" FROM collaboration.create_comment_template($1, $2, $3, $4)',
  createSharedTemplate:
    'SELECT template_id AS id, created_at AS "createdAt" FROM collaboration.create_comment_template($1, $2, $3, $4, $5::uuid)',
  updateTemplate: "SELECT collaboration.update_comment_template($1::uuid, $2, $3, $4, $5)",
  updateTemplateSharing:
    "SELECT collaboration.update_comment_template($1::uuid, $2, $3, $4, $5, $6::uuid)",
  listTemplates:
    'SELECT template_id AS "templateId", kind, body, label, category, created_at AS "createdAt" FROM collaboration.list_comment_templates()',
  listBank:
    'SELECT template_id AS "templateId", kind, body, label, category, shared_course_id AS "sharedCourseId", mine, created_at AS "createdAt" FROM collaboration.list_comment_bank()',
  deleteTemplate: "SELECT collaboration.delete_comment_template($1::uuid)",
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

function templateRefusal(thrown: unknown): TemplateRefusal {
  return codeOf(thrown) === "ZD404" ? { status: "course_not_taught" } : refusal(thrown);
}

function iso(value: unknown): string {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) throw new Malformed();
  return value.toISOString();
}
function text(value: unknown): string {
  if (typeof value !== "string") throw new Malformed();
  return value;
}
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isKind(value: unknown): value is TemplateKind {
  return (TEMPLATE_KINDS as readonly unknown[]).includes(value);
}

function created(rows: readonly Record<string, unknown>[]): Created {
  if (rows.length !== 1) throw new Malformed();
  return { status: "created", id: text(rows[0]!.id), createdAt: iso(rows[0]!.createdAt) };
}
const textOrNull = (value: unknown) => (value === null ? null : text(value));
function toNote(row: Record<string, unknown>): TeacherNote {
  if (row.anchor !== null && !isObject(row.anchor)) throw new Malformed();
  return {
    noteId: text(row.noteId),
    body: text(row.body),
    anchor: row.anchor,
    paragraphId: textOrNull(row.paragraphId),
    threadId: textOrNull(row.threadId),
    eventId: textOrNull(row.eventId),
    createdAt: iso(row.createdAt),
  };
}
function toCategory(value: unknown): TemplateCategory | null {
  if (value === null) return null;
  if (!(TEMPLATE_CATEGORIES as readonly unknown[]).includes(value)) throw new Malformed();
  return value as TemplateCategory;
}
function toTemplate(row: Record<string, unknown>): CommentTemplate {
  if (!isKind(row.kind)) throw new Malformed();
  return {
    templateId: text(row.templateId),
    kind: row.kind,
    body: text(row.body),
    label: row.label === null ? null : text(row.label),
    category: toCategory(row.category),
    createdAt: iso(row.createdAt),
  };
}
function toBankTemplate(row: Record<string, unknown>): BankTemplate {
  if (typeof row.mine !== "boolean") throw new Malformed();
  return {
    ...toTemplate(row),
    sharedCourseId: row.sharedCourseId === null ? null : text(row.sharedCourseId),
    mine: row.mine,
  };
}

export function createTeacherNotes(withActor: WithActor): TeacherNotes {
  async function answered<T, R>(
    transaction: () => Promise<T>,
    refuse: (thrown: unknown) => R,
  ): Promise<T | R | Refusal> {
    try {
      return await transaction();
    } catch (thrown) {
      return thrown instanceof Malformed ? { status: "unavailable" } : refuse(thrown);
    }
  }
  const run = <T>(token: string, fn: (tx: ActorTransaction) => Promise<T>) =>
    answered(() => withActor(token, fn), refusal);
  const runOfWork = <T>(
    token: string,
    documentId: string,
    fn: (tx: ActorTransaction, workId: string) => Promise<T>,
  ) =>
    answered(() => withWork(withActor, token, documentId, (tx, work) => fn(tx, work.id)), refusal);
  const runTemplate = <T>(token: string, fn: (tx: ActorTransaction) => Promise<T>) =>
    answered(() => withActor(token, fn), templateRefusal);
  const rowsOf = async (tx: ActorTransaction, sql: string, params: unknown[]) =>
    (await tx.query<Record<string, unknown>>(sql, params)).rows;

  return {
    createNote: (token, documentId, body, anchor, place = {}) =>
      runOfWork(token, documentId, async (tx, workId) => {
        const eventId = place.eventId ?? null;
        if (eventId !== null) {
          // The step has its own RPC, which knows no other place.
          if (anchor !== null || (place.paragraphId ?? place.threadId ?? null) !== null) {
            return { status: "invalid" as const };
          }
          return created(await rowsOf(tx, SQL.createStepNote, [workId, body, eventId]));
        }
        return created(
          await rowsOf(tx, SQL.createNote, [
            workId,
            body,
            anchor === null ? null : JSON.stringify(anchor),
            place.paragraphId ?? null,
            place.threadId ?? null,
          ]),
        );
      }),
    listNotes: (token, documentId) =>
      runOfWork(token, documentId, async (tx, workId) => ({
        status: "ok" as const,
        items: (await rowsOf(tx, SQL.listNotes, [workId])).map(toNote),
      })),
    deleteNote: (token, noteId) =>
      run(token, async (tx) => {
        await rowsOf(tx, SQL.deleteNote, [noteId]);
        return { status: "deleted" as const };
      }),
    createTemplate: (token, body, kind, label = null, category = null, sharedCourseId = null) =>
      runTemplate(token, async (tx) => {
        const values = [body, kind, label, category];
        return created(
          sharedCourseId === null
            ? await rowsOf(tx, SQL.createTemplate, values)
            : await rowsOf(tx, SQL.createSharedTemplate, [...values, sharedCourseId]),
        );
      }),
    updateTemplate: (token, templateId, body, kind, label, category, sharedCourseId) =>
      runTemplate(token, async (tx) => {
        const values = [templateId, body, kind, label, category];
        await (sharedCourseId === undefined
          ? rowsOf(tx, SQL.updateTemplate, values)
          : rowsOf(tx, SQL.updateTemplateSharing, [...values, sharedCourseId]));
        return { status: "updated" as const };
      }),
    listTemplates: (token) =>
      run(token, async (tx) => ({
        status: "ok" as const,
        items: (await rowsOf(tx, SQL.listTemplates, [])).map(toTemplate),
      })),
    listBank: (token) =>
      run(token, async (tx) => ({
        status: "ok" as const,
        items: (await rowsOf(tx, SQL.listBank, [])).map(toBankTemplate),
      })),
    deleteTemplate: (token, templateId) =>
      run(token, async (tx) => {
        await rowsOf(tx, SQL.deleteTemplate, [templateId]);
        return { status: "deleted" as const };
      }),
  };
}
