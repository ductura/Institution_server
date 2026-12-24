import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { CommentText, Id, Instant, TextAnchor, WorkId } from "./comments.ts";
import { RequestKeyWithoutConflict } from "./request-key.ts";
import { MUTATION_GUARD } from "./shared.ts";

// SRV-PREDANO-2 (Ductus#2071, LAB-EDITOR c.7667121802, approved 13. 12. 2026;
// prototype "Ductura_Predani_rad", "Pitanje za obranu"): the questions a mentor
// prepares for the defence while reading a submitted work, over the RPCs of
// 20261223540000 (server/database/teacher-defence-questions). A question is
// its author's alone: only a teacher of the work writes and lists, and only
// their own; another teacher of the same work, the student and everyone else
// never learn that one exists. A question is not a view of the work: no other
// route (comments, notes, summary, export, submission) carries it, and it is
// not part of the access log. Identity, institution and role are never in a
// body; the RPCs take them from the session. What the student may read later
// (a published conclusion) is SRV-PREDANO-4 and not here.

/** At most this many questions of one teacher on one work (ZD422 above it). */
export const DEFENCE_QUESTIONS_MAX = 100;

/** A stored question; the anchor is null for a question on the work as a whole. */
const DefenceQuestion = closed({
  id: Id,
  text: CommentText,
  anchor: Type.Union([TextAnchor, Type.Null()]),
  createdAt: Instant,
});

export const teacherDefenceQuestionsGet = defineRoute({
  id: "teacher.defence-questions.get",
  method: "GET",
  path: "/api/v1/teacher/works/{documentId}/defence-questions",
  inventory: "app/api/teacher/works/[documentId]/defence-questions/route.ts",
  access: "course_teacher",
  summary:
    "The caller's own questions for the defence of a work, oldest first, then by id, at most 100. Only a teacher of the work has any, and only their own: another teacher of the same work gets an empty list, the student and everyone else the same 404 as for a work that is not there (C-23). A question is never part of the work, its comments, the summary, an export or the submission, and reading it writes nothing in the access log.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the caller's questions, possibly none",
      body: closed({
        questions: Type.Array(DefenceQuestion, { maxItems: DEFENCE_QUESTIONS_MAX }),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherDefenceQuestionsPost = defineRoute({
  id: "teacher.defence-questions.post",
  method: "POST",
  path: "/api/v1/teacher/works/{documentId}/defence-questions",
  inventory: "app/api/teacher/works/[documentId]/defence-questions/route.ts",
  access: "course_teacher",
  summary:
    "Writes a question for the defence of a work that only its author reads: {text, anchor}, anchor a text anchor of a paragraph or null for the work as a whole. The text is as a comment's: 1 to 2000 characters with a non-space, NFC, no control character but newline and tab, no bidi control; at most 8 KiB, sent as application/json. At most 100 questions of one teacher on one work (422). Nothing of the work changes. Only a teacher of the work may; every other caller gets 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 8 * 1024,
    body: closed({
      text: CommentText,
      anchor: Type.Union([TextAnchor, Type.Null()]),
      requestKey: RequestKeyWithoutConflict,
    }),
  },
  responses: [
    {
      status: 201,
      description: "the written question",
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

export const teacherDefenceQuestionsRoutes = [
  teacherDefenceQuestionsGet,
  teacherDefenceQuestionsPost,
] as const;
