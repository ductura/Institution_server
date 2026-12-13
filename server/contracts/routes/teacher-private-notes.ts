import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { CommentText, Instant, WorkId } from "./comments.ts";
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

export const teacherPrivateNotesRoutes = [teacherPrivateNotesGet, teacherPrivateNotesPut] as const;
