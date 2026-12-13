import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { CommentText, Id, Instant, TextAnchor, WorkId } from "./comments.ts";
import { MUTATION_GUARD } from "./shared.ts";

// SRV-PREDANO-1 (Ductus#2071, LAB-EDITOR c.7667121802, approved by the
// orchestrator 13. 12. 2026): the mentor's private notes beside a paragraph of
// a submitted work, one per teacher, work and paragraph, over the RPCs of
// 20261223470000 (server/database/teacher-private-notes). Like the notes of
// D-130 (work.teacher-notes.*) a note is its author's alone: only a teacher
// of the work reads and writes it, and only their own; another teacher of the
// same work, the student and everyone else never learn that one exists
// (PRODUCT.md §5 rule 5). No other route, summary, export or submission
// carries it, and it is not part of the access log. Identity, institution and
// author are never in a request: the session decides.

/** The maximum number of paragraphs with a note of one teacher on one work. */
export const PRIVATE_NOTES_PER_WORK = 500;

/**
 * A paragraph's node id, as a text anchor names it (isNodeId): a UUID of
 * version 1 to 8 in lowercase, as the server stores and returns it.
 */
export const ParagraphId = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
});

/** A stored note: its paragraph, its text and when it was last set. */
export const PrivateNote = closed({
  paragraphId: ParagraphId,
  text: CommentText,
  updatedAt: Instant,
});

export const teacherPrivateNotesGet = defineRoute({
  id: "teacher.private-notes.get",
  method: "GET",
  path: "/api/v1/teacher/works/{documentId}/private-notes",
  inventory: "app/api/teacher/works/[documentId]/private-notes/route.ts",
  access: "course_teacher",
  summary:
    "The caller's own private notes beside the paragraphs of a work, oldest change first, then by paragraph id, at most 500, possibly none. Only a teacher of the work has any, and only their own: another teacher of the same work gets their own (or none); the student, everyone else, an unknown work and a malformed id all read the same 404. A note is never part of the work, its comments, the summary, an export or the submission, and the read writes nothing in the access log.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the caller's notes, possibly none",
      body: closed({ notes: Type.Array(PrivateNote, { maxItems: PRIVATE_NOTES_PER_WORK }) }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherPrivateNotesPut = defineRoute({
  id: "teacher.private-notes.put",
  method: "PUT",
  path: "/api/v1/teacher/works/{documentId}/private-notes",
  inventory: "app/api/teacher/works/[documentId]/private-notes/route.ts",
  access: "course_teacher",
  summary:
    "Sets the caller's private note beside one paragraph, replacing it: {paragraphId, text}, paragraphId the node id of the paragraph (a lowercase UUID of version 1 to 8), text as a comment's (1 to 2000 characters with a non-space, NFC, no control character but newline and tab, no bidi control) or null to remove the note, so a removed note reads as never set. At most 8 KiB, sent as application/json. At most 500 paragraphs with a note of one teacher on one work (422). Answers the paragraph with its saved text and time, or null for both when removed. Nothing of the work changes. Only a teacher of the work; every other caller gets 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 8 * 1024,
    body: closed({ paragraphId: ParagraphId, text: Type.Union([CommentText, Type.Null()]) }),
  },
  responses: [
    {
      status: 200,
      description: "the paragraph's note as saved, or null text and time when removed",
      body: closed({
        paragraphId: ParagraphId,
        text: Type.Union([CommentText, Type.Null()]),
        updatedAt: Type.Union([Instant, Type.Null()]),
      }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

// SRV-PREDANO-5 (Ductus#2071, LAB-EDITOR c.7667436658, approved by the
// orchestrator 13. 12. 2026): notes beside a marked passage of the text of a
// submitted work, per work and revision, over the RPCs of 20261223590000. It
// builds on the private notes above: the same module, the same edge and the
// same rule that only a teacher of the work reads and writes, and only their
// own. A note has a kind (`personal` is the teacher's own and never reaches
// the student; `must`, `sugg` and `praise` are feedback, the kinds of the
// comment bank without the question) and a state (`draft` is unconfirmed,
// `confirmed`). The student of the work reads only the confirmed notes of a
// feedback kind (student.text-notes.get): the server filters, a personal note
// or a draft never leaves it. The quote of a new note must be exactly the
// characters startHint..endHint of its paragraph in the submitted revision
// (422 otherwise); the anchor never changes after that. A change carries the
// rev last read and a stale one is 409, so two tabs never overwrite each other.

/** At most this many notes of one teacher on one revision of a work. */
export const TEXT_NOTES_PER_REVISION = 500;
/** The longest text of a note, in code points. */
export const TEXT_NOTE_MAX_CHARACTERS = 3200;

const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
/**
 * A note: 1 to 3200 code points with a non-space, as a comment otherwise. NFC,
 * no control character but newline and tab and no bidi control stay the
 * server's (422).
 */
export const TextNoteText = Type.String({
  pattern: `^(?=[\\s\\S]*\\S)(?:${CODE_POINT}|[^\\uD800-\\uDFFF]){1,${TEXT_NOTE_MAX_CHARACTERS}}(?![\\s\\S])`,
});
/** The kinds of a note: the teacher's own, or feedback for the student. */
export const TextNoteKind = Type.Union([
  Type.Literal("personal"),
  Type.Literal("must"),
  Type.Literal("sugg"),
  Type.Literal("praise"),
]);
/** The kinds the student may be given: never `personal`. */
const FeedbackKind = Type.Union([
  Type.Literal("must"),
  Type.Literal("sugg"),
  Type.Literal("praise"),
]);
/** `draft` is unconfirmed and never reaches the student. */
export const TextNoteState = Type.Union([Type.Literal("draft"), Type.Literal("confirmed")]);
/** A revision number of the work in a path, as teacher.work.submitted-version.get. */
const RevisionText = Type.String({ pattern: "^[1-9][0-9]{0,15}(?![\\s\\S])" });
const Revision = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
/** The optimistic lock of a note: 1 when written, one more with every change. */
const NoteRev = Type.Integer({ minimum: 1, maximum: 2_147_483_647 });

/** A note as its author reads it. */
export const TextNote = closed({
  id: Id,
  revision: Revision,
  kind: TextNoteKind,
  state: TextNoteState,
  anchor: TextAnchor,
  text: TextNoteText,
  rev: NoteRev,
  createdAt: Instant,
  updatedAt: Instant,
});

/** A note as the student of the work reads it: confirmed, of a feedback kind, no author. */
export const StudentTextNote = closed({
  id: Id,
  kind: FeedbackKind,
  anchor: TextAnchor,
  text: TextNoteText,
  updatedAt: Instant,
});

const RevisionParams = closed({ documentId: WorkId, revision: RevisionText });
const NoteParams = closed({ documentId: WorkId, noteId: Id });
const WRITE_ERRORS = [
  ...MUTATION_GUARD,
  error(401, "unauthorized"),
  error(404, "not_found"),
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  error(422, "invalid_input"),
  error(503, "unavailable"),
];

export const teacherTextNotesGet = defineRoute({
  id: "teacher.text-notes.get",
  method: "GET",
  path: "/api/v1/teacher/works/{documentId}/revisions/{revision}/text-notes",
  inventory: "app/api/teacher/works/[documentId]/revisions/[revision]/text-notes/route.ts",
  access: "course_teacher",
  summary:
    "The caller's own notes beside passages of one revision of a work, of every kind and state, oldest first, then by id, at most 500, possibly none. Only a teacher of the work has any, and only their own: another teacher of the same work gets their own (or none); the student, everyone else, an unknown work and a malformed id all read the same 404. A malformed revision is 422. The read writes nothing in the access log.",
  request: { params: RevisionParams },
  responses: [
    {
      status: 200,
      description: "the caller's notes on the revision, possibly none",
      body: closed({ notes: Type.Array(TextNote, { maxItems: TEXT_NOTES_PER_REVISION }) }),
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const teacherTextNotesPost = defineRoute({
  id: "teacher.text-notes.post",
  method: "POST",
  path: "/api/v1/teacher/works/{documentId}/revisions/{revision}/text-notes",
  inventory: "app/api/teacher/works/[documentId]/revisions/[revision]/text-notes/route.ts",
  access: "course_teacher",
  summary:
    "Writes a note beside a passage of the submitted revision of a work: {kind, state, anchor, text}. kind is personal (the teacher's own, never shown to the student) or must, sugg or praise; state is draft (unconfirmed, never shown to the student) or confirmed. anchor is a text anchor whose quote must be exactly the characters startHint to endHint (UTF-16 units) of its paragraph in that revision, else 422. text is 1 to 3200 characters with a non-space, NFC, no control character but newline and tab, no bidi control. At most 16 KiB, sent as application/json. At most 500 notes of one teacher on one revision (422). Only the revision of the live submission takes a note; another revision, a work not submitted, the student, another course's teacher and an unknown work read 404. Answers the note with rev 1. The check reads the submitted text, as teacher.work.submitted-version.get does.",
  request: {
    params: RevisionParams,
    contentType: "application/json",
    maxBodyBytes: 16 * 1024,
    body: closed({
      kind: TextNoteKind,
      state: TextNoteState,
      anchor: TextAnchor,
      text: TextNoteText,
    }),
  },
  responses: [{ status: 201, description: "the written note", body: TextNote }],
  errors: WRITE_ERRORS,
});

export const teacherTextNotePatch = defineRoute({
  id: "teacher.text-note.patch",
  method: "PATCH",
  path: "/api/v1/teacher/works/{documentId}/text-notes/{noteId}",
  inventory: "app/api/teacher/works/[documentId]/text-notes/[noteId]/route.ts",
  access: "course_teacher",
  summary:
    "Changes the kind, the state or the text of a note of the caller: {rev, kind?, state?, text?}, at least one besides rev (422 otherwise), each as for a new note. rev must be the note's rev as last read; another is 409 conflict and nothing changes. A change raises rev by one and answers the note as it now is; the anchor and the revision never change. Another's note, a note of another work, an unknown note and a work the caller no longer teaches read 404.",
  request: {
    params: NoteParams,
    contentType: "application/json",
    maxBodyBytes: 16 * 1024,
    body: Type.Object(
      {
        rev: NoteRev,
        kind: Type.Optional(TextNoteKind),
        state: Type.Optional(TextNoteState),
        text: Type.Optional(TextNoteText),
      },
      { additionalProperties: false, minProperties: 2 },
    ),
  },
  responses: [{ status: 200, description: "the note as it now is", body: TextNote }],
  errors: [...WRITE_ERRORS, error(409, "conflict")],
});

export const teacherTextNoteDelete = defineRoute({
  id: "teacher.text-note.delete",
  method: "DELETE",
  path: "/api/v1/teacher/works/{documentId}/text-notes/{noteId}",
  inventory: "app/api/teacher/works/[documentId]/text-notes/[noteId]/route.ts",
  access: "course_teacher",
  summary:
    "Removes a note of the caller while they are still a teacher of its work; a confirmed feedback note is then no longer shown to the student either. Another's note, a note of another work, an unknown note and a malformed id read 404.",
  request: { params: NoteParams },
  responses: [{ status: 204, description: "removed" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const studentTextNotesGet = defineRoute({
  id: "student.text-notes.get",
  method: "GET",
  path: "/api/v1/student/works/{documentId}/revisions/{revision}/text-notes",
  inventory: "app/api/student/works/[documentId]/revisions/[revision]/text-notes/route.ts",
  access: "student_owner",
  summary:
    "The teachers' notes the student of a work may read on one of its revisions: only confirmed notes of the kinds must, sugg and praise, oldest first, then by id, without the author. A personal note and an unconfirmed draft are never answered, whoever wrote them; the server filters. A teacher, everyone else, an unknown work and a malformed id read 404; a malformed revision is 422.",
  request: { params: RevisionParams },
  responses: [
    {
      status: 200,
      description: "the confirmed feedback notes on the revision, possibly none",
      body: closed({ notes: Type.Array(StudentTextNote, { maxItems: 5_000 }) }),
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const teacherPrivateNotesRoutes = [
  teacherPrivateNotesGet,
  teacherPrivateNotesPut,
  teacherTextNotesGet,
  teacherTextNotesPost,
  teacherTextNotePatch,
  teacherTextNoteDelete,
  studentTextNotesGet,
] as const;
