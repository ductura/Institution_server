import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// SRV-PREDANO-4 (Ductus#2071, LAB-EDITOR proposal c.7667121802, approved by the
// orchestrator 13. 12. 2026): the mentor's closing review of a submitted work.
// A teacher of the work keeps a draft that only the teacher who wrote it reads,
// and publishes it once the work is submitted; the student who owns the work
// reads only the latest publication, never a draft, and nothing before the first
// one (404). No grade, points or level: the grade stays in Merlin/Studomat.
// Identity, institution and author are never in the request: the session
// decides, and the database decides the relation to the work (C-23).

/** The longest review, in characters (collaboration.is_consultation_text(body, 1, 8000)). */
export const WORK_CONCLUSION_MAX_LENGTH = 8000;

const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
/** A work id (evidence.document.id): 1 to 256 code points, trimmed, no control character. */
const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)(?![\\s\\S])`,
});
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
/** The text of a review: 1 to 8000 characters with a non-space; newline and tab allowed. */
const ConclusionText = Type.String({ minLength: 1, maxLength: WORK_CONCLUSION_MAX_LENGTH });

const Draft = closed({ text: ConclusionText, updatedAt: Instant });
const Published = closed({ text: ConclusionText, publishedAt: Instant });

/** The teacher's view: the caller's own draft and the latest publication of the work. */
const TeacherConclusion = closed({
  draft: Type.Union([Draft, Type.Null()]),
  published: Type.Union([Published, Type.Null()]),
});

const TEACHER_PATH = "/api/v1/teacher/works/{documentId}/conclusion";
const TEACHER_INVENTORY = "app/api/teacher/works/[documentId]/conclusion/route.ts";

export const teacherWorkConclusionGet = defineRoute({
  id: "teacher.work-conclusion.get",
  method: "GET",
  path: TEACHER_PATH,
  inventory: TEACHER_INVENTORY,
  access: "course_teacher",
  summary:
    "The caller's own draft of the closing review of a work (null when none) and the latest publication of the work (null before the first one). Only a teacher of the work; another teacher of the same work never reads this draft. The student, a co-mentor by work grant, an administrator, an unknown work and a malformed id all read the same 404. No grade is part of it.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the own draft and the latest publication",
      body: TeacherConclusion,
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherWorkConclusionPut = defineRoute({
  id: "teacher.work-conclusion.put",
  method: "PUT",
  path: TEACHER_PATH,
  inventory: TEACHER_INVENTORY,
  access: "course_teacher",
  summary:
    "Sets the caller's own draft of the closing review, replacing it; a null text clears it. The draft is never shown to the student and never changes a publication. Answers the same body as teacher.work-conclusion.get. Text in NFC, with a non-space, no control character but newline and tab and no bidirectional override, else 422. Only a teacher of the work; everyone else reads 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 64 * 1024,
    body: closed({ text: Type.Union([ConclusionText, Type.Null()]) }),
  },
  responses: [
    {
      status: 200,
      description: "the saved draft and the latest publication",
      body: TeacherConclusion,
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

export const teacherWorkConclusionPublishPost = defineRoute({
  id: "teacher.work-conclusion-publish.post",
  method: "POST",
  path: "/api/v1/teacher/works/{documentId}/conclusion/publish",
  inventory: "app/api/teacher/works/[documentId]/conclusion/publish/route.ts",
  access: "course_teacher",
  summary:
    "Publishes the caller's own draft as the closing review the student reads; the draft stays, so it may be corrected and published again, and the student then reads only the latest publication. Publishing the same text again is a retry and adds nothing. No draft, a work that is not submitted (or withdrawn) and another publication at the same moment are 409. Touches neither the submission nor the evidence. Only a teacher of the work; everyone else reads 404. No body.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the draft and the publication now shown",
      body: TeacherConclusion,
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const studentWorkConclusionGet = defineRoute({
  id: "student.work-conclusion.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/conclusion",
  inventory: "app/api/works/[documentId]/conclusion/route.ts",
  access: "student_owner",
  summary:
    "The latest published closing review of the caller's own work: its text and when it was published, never a draft, the author, an earlier publication or a grade. Before the first publication 404, the same answer as for a teacher, another student, an unknown work and a malformed id.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [{ status: 200, description: "the latest publication", body: Published }],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const workConclusionRoutes = [
  teacherWorkConclusionGet,
  teacherWorkConclusionPut,
  teacherWorkConclusionPublishPost,
  studentWorkConclusionGet,
] as const;
