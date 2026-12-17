import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// SRV-PREDANO-3 (Ductus#2071 c.7667121802, LAB-EDITOR proposal approved by the
// orchestrator on 13 Dec 2026): the mentor's reading progress on a submitted
// work, the chapters the teacher has marked as read. It is the teacher's own
// working note, like the working criteria (SRV-1107): only the teacher of the
// work who marked them reads and writes them; the student of the work, another
// teacher of it, an unknown work and a malformed id all read the same 404. It
// is not work.reading-place.* (MK-9), which is the student owner's one place
// in the work and refuses every teacher. A chapter is a node of the document
// (a heading's nodeId), never its text. Nothing here touches the document, its
// hash chain or the access log, and no number, rank or grade is computed from
// it. Identity, institution and author are never in the request: the session
// decides (20261223450000).

/** The most chapters one teacher marks as read on one work. */
export const READING_PROGRESS_MAX_CHAPTERS = 500;

const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
const END = "(?![\\s\\S])";
/** A work id (evidence.document.id): 1 to 256 code points, trimmed, no control character. */
const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)${END}`,
});
/** A chapter as the client names it: a node of the document, as WorkPlace.nodeId. */
const ChapterInput = Type.String({
  pattern:
    "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
});
/** A chapter as the server answers it: the same node, lowercase. */
const ChapterId = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}${END}`,
});
/** The instant as Date.toISOString writes it, in UTC. */
const Instant = Type.String({
  pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z${END}`,
});

/** The chapters marked as read, earliest first, then by node. */
export const ReadingProgress = closed({
  chapters: Type.Array(closed({ nodeId: ChapterId, readAt: Instant }), {
    maxItems: READING_PROGRESS_MAX_CHAPTERS,
  }),
});

const params = closed({ documentId: WorkId });

export const teacherReadingProgressGet = defineRoute({
  id: "teacher.reading-progress.get",
  method: "GET",
  path: "/api/v1/teacher/works/{documentId}/reading-progress",
  inventory: "app/api/teacher/works/[documentId]/reading-progress/route.ts",
  access: "course_teacher",
  summary:
    "The chapters of a work the caller has marked as read: {chapters: [{nodeId, readAt}]}, earliest first, then by node; empty while none is marked. A chapter is a node of the document, never its text. Only the teacher of the work who marked them reads them; the student of the work, another teacher of it, a teacher of another course, another institution, an unknown work and a malformed id all read the same 404. The read writes nothing in the access log.",
  request: { params },
  responses: [{ status: 200, description: "the chapters marked as read", body: ReadingProgress }],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherReadingProgressPut = defineRoute({
  id: "teacher.reading-progress.put",
  method: "PUT",
  path: "/api/v1/teacher/works/{documentId}/reading-progress",
  inventory: "app/api/teacher/works/[documentId]/reading-progress/route.ts",
  access: "course_teacher",
  summary: `Replaces the chapters the caller has marked as read on a work: {chapters: [nodeId]}, at most ${READING_PROGRESS_MAX_CHAPTERS}, each once; an empty list clears them. A chapter that stays marked keeps its readAt, a new one is read now. A repeated chapter is 422, never silently merged. Answers what the caller now keeps, as teacher.reading-progress.get. Only the teacher of the work; the student of the work, another teacher of it, an unknown work and a malformed id all read the same 404.`,
  request: {
    params,
    contentType: "application/json",
    maxBodyBytes: 32 * 1024,
    body: closed({
      chapters: Type.Array(ChapterInput, { maxItems: READING_PROGRESS_MAX_CHAPTERS }),
    }),
  },
  responses: [
    { status: 200, description: "the chapters now marked as read", body: ReadingProgress },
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

export const teacherReadingProgressRoutes = [
  teacherReadingProgressGet,
  teacherReadingProgressPut,
] as const;
