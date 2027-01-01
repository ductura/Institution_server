import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { CommentText, Id, Instant, NodeId, TextAnchor, WorkId } from "./comments.ts";
import { MUTATION_GUARD } from "./shared.ts";

// ED-CIJELI-SRV-PRIVATNE-BILJESKE (Ductus#2063 c.7424165640; D-130, PRODUCT.md
// §5 rule 5): the edge of the mentor's working notes on a work, over the port
// and RPCs of SRV-8B (20261121120000, server/database/teacher-notes). A note
// is its author's alone: only a teacher of the work writes and lists, and only
// their own; another teacher of the same work, the student and everyone else
// never learn that one exists. A note is not a view of the work: no other
// route (comments, summary, export, submission) carries it, and it is not
// part of the access log. Identity, institution and role are never in a body;
// the RPCs take them from the session. Where the student reads them is a
// separate decision and not here.
//
// SRV-BILJESKE-RAD (Ductus#2074, LAB-EDITOR c.7660784257): a note also stands
// on a paragraph (paragraphId, a node id without a quoted passage) or on a
// comment thread of the same work the author can see (threadId), over
// create_teacher_note_v2 and list_teacher_notes_v2 (20261223760000). At most
// one of anchor, paragraphId and threadId is set; none is the work as a whole.
// Both fields are optional and additive, so an older client keeps working; the
// summaries stay as they were, since contracts:breaking counts a changed
// summary as breaking. A threadId of no thread, of another work or of another
// teacher's draft is one answer, 422, as is more than one place.
//
// R-3: a note also stands on one step of the replay (step.eventId, over
// create_teacher_step_note and list_teacher_notes_v3, 20261231235000). It is a
// fourth place, so at most one of the four is set (422). A note carries step
// only when it stands on one, so every other note keeps the shape it had. The
// form of the id is checked, not whether the work has the step.

/** The paragraph of a note, by its node id; null or absent for none. */
const ParagraphPlace = Type.Optional(Type.Union([NodeId, Type.Null()]));
/** The comment thread of a note; null or absent for none. */
const ThreadPlace = Type.Optional(Type.Union([Id, Type.Null()]));

/** The step of a note, as the replay names it: hash of the segment, sequence of the event, step. */
const StepPlace = Type.Optional(
  closed({
    eventId: Type.String({
      minLength: 78,
      maxLength: 94,
      pattern: "^step-note/[0-9a-f]{64}/(0|[1-9][0-9]{0,8})/(0|[1-9][0-9]{0,8})$",
    }),
  }),
);

/** A stored note; anchor, paragraphId and threadId null and no step for a note on the work as a whole. */
const TeacherNote = closed({
  id: Id,
  text: CommentText,
  anchor: Type.Union([TextAnchor, Type.Null()]),
  paragraphId: ParagraphPlace,
  threadId: ThreadPlace,
  step: StepPlace,
  createdAt: Instant,
});

export const workTeacherNotesGet = defineRoute({
  id: "work.teacher-notes.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/teacher-notes",
  inventory: "app/api/works/[documentId]/teacher-notes/route.ts",
  access: "course_teacher",
  summary:
    "The caller's own notes on a work (D-130), oldest first, then by id, at most 500. Only a teacher of the work has any, and only their own: another teacher of the same work gets an empty list, the student and everyone else the same 404 as for a work that is not there (C-23). A note is never part of the work, its comments, the summary, an export or the submission.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the caller's notes, possibly none",
      body: closed({ notes: Type.Array(TeacherNote, { maxItems: 500 }) }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const workTeacherNotesPost = defineRoute({
  id: "work.teacher-notes.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/teacher-notes",
  inventory: "app/api/works/[documentId]/teacher-notes/route.ts",
  access: "course_teacher",
  summary:
    "Writes a note on a work that only its author reads (D-130): {text, anchor}, anchor a text anchor of a paragraph or null for the work as a whole. The text is as a comment's: 1 to 2000 characters with a non-space, NFC, no control character but newline and tab, no bidi control; at most 8 KiB, sent as application/json. At most 500 notes of one teacher on one work (422). Nothing of the work changes. Only a teacher of the work may; every other caller gets 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 8 * 1024,
    body: closed({
      text: CommentText,
      anchor: Type.Union([TextAnchor, Type.Null()]),
      paragraphId: ParagraphPlace,
      threadId: ThreadPlace,
      step: StepPlace,
    }),
  },
  responses: [
    {
      status: 201,
      description: "the written note",
      body: closed({ id: Id, createdAt: Instant }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const teacherNoteDelete = defineRoute({
  id: "teacher.note.delete",
  method: "DELETE",
  path: "/api/v1/teacher-notes/{noteId}",
  inventory: "app/api/teacher-notes/[noteId]/route.ts",
  access: "course_teacher",
  summary:
    "Removes a note of the caller while they are still a teacher of its work. Another's note, a note of a work the caller no longer teaches and one that is not there all answer 404.",
  request: { params: closed({ noteId: Id }) },
  responses: [{ status: 204, description: "removed" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const teacherNotesRoutes = [
  workTeacherNotesGet,
  workTeacherNotesPost,
  teacherNoteDelete,
] as const;
