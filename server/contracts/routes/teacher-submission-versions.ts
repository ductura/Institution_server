import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { DocumentKind, MUTATION_GUARD, WorkKind } from "./shared.ts";
import { READING_PROGRESS_MAX_CHAPTERS, ReadingProgress } from "./teacher-reading-progress.ts";
import { WorkId } from "./versions.ts";

// SRV-PREDANO-7 (LAB-EDITOR proposal Ductus#2071 c.7667436658, approved by the
// orchestrator on 13 Dec 2026): an earlier submitted version of a student's
// work for the teacher of that work, and the teacher's reading progress per
// version.
//
// A version is a revision the student submitted for the assignment and did not
// withdraw: the live submission or an earlier round that was returned for
// revision. The teacher picks one by its revision from
// teacher.submission-history.get (each submission event names its revision and
// round); a withdrawn submission was taken back before the teacher received it
// and is not a version. teacher.work.submitted-version.get is unchanged and
// still answers only the live submission.
//
// The reading progress is SRV-PREDANO-3 (teacher.reading-progress.*) keyed by
// the version too: the same body, the same rules and limits, the teacher's own
// working note. Only the teacher of the work who marked the chapters reads and
// writes them; nothing of it reaches the student, the document, its hash chain
// or the access log, and no number, rank or grade is computed from it
// (20261223980000). The text read writes a row of the access log, as every
// teacher's read of a saved version does (surface replay).

const RevisionText = Type.String({ pattern: "^[1-9][0-9]{0,15}(?![\\s\\S])" });
const Revision = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const ChapterInput = Type.String({
  pattern:
    "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
});
const params = closed({ documentId: WorkId, revision: RevisionText });

export const teacherWorkSubmissionVersionGet = defineRoute({
  id: "teacher.work.submission-version.get",
  method: "GET",
  path: "/api/v1/teacher/works/{documentId}/submission-versions/{revision}",
  inventory: "app/api/teacher/works/[documentId]/submission-versions/[revision]/route.ts",
  access: "course_teacher",
  summary:
    "One submitted version of a student's work, for a teacher of the course of the assignment: the canonical text of a revision the student submitted and did not withdraw, the live submission or an earlier round returned for revision. round is the attempt of that submission (the latest, when the same revision was submitted again); current is true for the live submission. A revision that was saved but not submitted, a withdrawn one, an unknown one, another course's teacher, the student of the work and an unknown or malformed work id all return 404. A malformed revision returns 422. The read writes a row of the access log.",
  request: { params },
  responses: [
    {
      status: 200,
      description: "the submitted version",
      body: closed({
        revision: Revision,
        round: Type.Integer({ minimum: 1, maximum: 1000 }),
        current: Type.Boolean(),
        document: Type.String({
          minLength: 1,
          maxLength: 2_097_152,
          description: "Canonical JSON of the document.",
        }),
        documentKind: Type.Optional(DocumentKind),
        workKind: Type.Optional(WorkKind),
      }),
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const teacherVersionReadingProgressGet = defineRoute({
  id: "teacher.version-reading-progress.get",
  method: "GET",
  path: "/api/v1/teacher/works/{documentId}/submission-versions/{revision}/reading-progress",
  inventory:
    "app/api/teacher/works/[documentId]/submission-versions/[revision]/reading-progress/route.ts",
  access: "course_teacher",
  summary:
    "The chapters of one submitted version of a work the caller has marked as read, as teacher.reading-progress.get: {chapters: [{nodeId, readAt}]}, earliest first, then by node; empty while none is marked. The version is a revision the student submitted and did not withdraw. Only the teacher of the work who marked them reads them; the student of the work, another teacher of it, a teacher of another course, another institution, a revision that is not a version, an unknown work and a malformed id all read the same 404. A malformed revision returns 422. The read writes nothing in the access log.",
  request: { params },
  responses: [{ status: 200, description: "the chapters marked as read", body: ReadingProgress }],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const teacherVersionReadingProgressPut = defineRoute({
  id: "teacher.version-reading-progress.put",
  method: "PUT",
  path: "/api/v1/teacher/works/{documentId}/submission-versions/{revision}/reading-progress",
  inventory:
    "app/api/teacher/works/[documentId]/submission-versions/[revision]/reading-progress/route.ts",
  access: "course_teacher",
  summary: `Replaces the chapters the caller has marked as read in one submitted version of a work, as teacher.reading-progress.put does for the work: {chapters: [nodeId]}, at most ${READING_PROGRESS_MAX_CHAPTERS}, each once; an empty list clears them. A chapter that stays marked keeps its readAt, a new one is read now; another version is never changed. A repeated chapter is 422, never silently merged. Answers what the caller now keeps in that version, as teacher.version-reading-progress.get. Only the teacher of the work, and only in a revision the student submitted and did not withdraw; anyone else, another revision, an unknown work and a malformed id all read the same 404.`,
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

export const teacherSubmissionVersionRoutes = [
  teacherWorkSubmissionVersionGet,
  teacherVersionReadingProgressGet,
  teacherVersionReadingProgressPut,
] as const;
