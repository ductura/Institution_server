import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { ExpectedShownSubmissionId, MUTATION_GUARD, ShownSubmissionId } from "./shared.ts";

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

export const teacherWorkConclusionForSubmissionPut = defineRoute({
  id: "teacher.work-conclusion-for-submission.put",
  method: "PUT",
  path: `${TEACHER_PATH}/submission`,
  inventory: "app/api/teacher/works/[documentId]/conclusion/submission/route.ts",
  access: "course_teacher",
  summary:
    "ARH-C1: teacher.work-conclusion.put for the submission the teacher was shown: the same body and answer, with expectedSubmissionId. The draft is written only while that is still the live submission of the work, null while it has none; any other is 409 conflict and nothing is written. Only the teacher of the work; everyone else reads 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 64 * 1024,
    body: closed({
      text: Type.Union([ConclusionText, Type.Null()]),
      expectedSubmissionId: ShownSubmissionId,
    }),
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
    error(409, "conflict"),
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

// ARH-C1: a route of its own, because the one above takes no body and its refusals are closed.
export const teacherWorkConclusionPublishForSubmissionPost = defineRoute({
  id: "teacher.work-conclusion-publish-for-submission.post",
  method: "POST",
  path: "/api/v1/teacher/works/{documentId}/conclusion/publish/submission",
  inventory: "app/api/teacher/works/[documentId]/conclusion/publish/submission/route.ts",
  access: "course_teacher",
  summary:
    "ARH-C1: teacher.work-conclusion-publish.post for the submission the teacher was shown: exactly {expectedSubmissionId}, at most 1 KiB, sent as application/json. The draft is published only while expectedSubmissionId is the live submission of the work; another one, or none, is 409 conflict and nothing is written. null says that the teacher was shown no submission, which is always 409, as only a submitted work has a closing review. The answer and every other refusal are those of teacher.work-conclusion-publish.post; whoever is not a teacher of the work reads the same 404 whatever the id.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({ expectedSubmissionId: ShownSubmissionId }),
  },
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
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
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

// SRV-PREDANO-6 (Ductus#2071, LAB-EDITOR proposal c.7667436658, approved by the orchestrator
// 13. 12. 2026): the same review with a draft under optimistic locking and an idempotent
// publication of an immutable package, and an export of only the published fields. These are new
// routes beside the four above, which keep their contract: a draft has a revision (`rev`, from one
// sequence, never repeated for the same draft), a save names the revision it replaces (null: no
// draft) and a stale one is 409; a publication names the draft revision it publishes and the same
// revision again answers the same package. A package never changes: its id, version (1 for the
// first publication of the work), text, instant and the SHA-256 of its UTF-8 text stay as they
// were. Still no grade (Merlin/Studomat), never the author to the student.

/** The export format of a published review (`format` of the export body). */
export const WORK_CONCLUSION_EXPORT_FORMAT = "ductura.work-conclusion.v1";

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** A draft revision: a non-negative safe integer. */
const DraftRev = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const Sha256 = Type.String({ pattern: "^[0-9a-f]{64}$" });

const LockedDraft = closed({ text: ConclusionText, rev: DraftRev, updatedAt: Instant });
/** One published package: immutable once made. */
const ConclusionPackage = closed({
  id: Uuid,
  version: Type.Integer({ minimum: 1, maximum: 2147483647 }),
  text: ConclusionText,
  publishedAt: Instant,
  contentSha256: Sha256,
});
/** The teacher's view: the own draft with its revision and the latest package of the work. */
const TeacherConclusionState = closed({
  draft: Type.Union([LockedDraft, Type.Null()]),
  published: Type.Union([ConclusionPackage, Type.Null()]),
});
/** Only the published fields of the latest package, as a file. */
const ConclusionExport = closed({
  format: Type.Literal(WORK_CONCLUSION_EXPORT_FORMAT),
  documentId: WorkId,
  packageId: Uuid,
  version: Type.Integer({ minimum: 1, maximum: 2147483647 }),
  text: ConclusionText,
  publishedAt: Instant,
  contentSha256: Sha256,
});

const DRAFT_PATH = "/api/v1/teacher/works/{documentId}/conclusion/draft";
const DRAFT_INVENTORY = "app/api/teacher/works/[documentId]/conclusion/draft/route.ts";

export const teacherWorkConclusionDraftGet = defineRoute({
  id: "teacher.work-conclusion-draft.get",
  method: "GET",
  path: DRAFT_PATH,
  inventory: DRAFT_INVENTORY,
  access: "course_teacher",
  summary:
    "The caller's own draft of the closing review with its revision (null when none) and the latest published package of the work (null before the first one): id, version, text, instant and the SHA-256 of the text. Only a teacher of the work; another teacher never reads this draft. Everyone else, an unknown work and a malformed id read the same 404. No grade.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the own draft with its revision and the latest package",
      body: TeacherConclusionState,
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherWorkConclusionDraftPut = defineRoute({
  id: "teacher.work-conclusion-draft.put",
  method: "PUT",
  path: DRAFT_PATH,
  inventory: DRAFT_INVENTORY,
  access: "course_teacher",
  summary:
    "Sets the caller's own draft of the closing review (a null text clears it) only when rev is the revision of the draft the caller holds, null when the caller holds none; any other revision is 409 and changes nothing. A saved draft gets a new revision. The draft is never shown to the student and never changes a package. Text in NFC, with a non-space, no control character but newline and tab and no bidirectional override, else 422. Only a teacher of the work; everyone else reads 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 64 * 1024,
    body: closed({
      text: Type.Union([ConclusionText, Type.Null()]),
      rev: Type.Union([DraftRev, Type.Null()]),
      expectedSubmissionId: ExpectedShownSubmissionId,
    }),
  },
  responses: [
    {
      status: 200,
      description: "the saved draft with its new revision and the latest package",
      body: TeacherConclusionState,
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const teacherWorkConclusionPackagesPost = defineRoute({
  id: "teacher.work-conclusion-packages.post",
  method: "POST",
  path: "/api/v1/teacher/works/{documentId}/conclusion/packages",
  inventory: "app/api/teacher/works/[documentId]/conclusion/packages/route.ts",
  access: "course_teacher",
  summary:
    "Publishes the caller's own draft at revision rev as an immutable package the student reads; the draft stays. Idempotent: the same revision again answers the package it made and adds nothing, and a draft with the text of the latest package answers that package. A revision the caller does not hold, no draft, a work that is not submitted (or withdrawn) and another publication at the same moment are 409. Answers the draft, the latest package and the package of this call. Touches neither the submission nor the evidence. Only a teacher of the work; everyone else reads 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({
      rev: DraftRev,
      expectedSubmissionId: Type.Optional(
        Type.Union(ShownSubmissionId.anyOf, {
          description:
            "ARH-C1: the live submission the teacher was shown, null when they were shown none. When the work has another one, or none, or for null any, the answer is 409 conflict and nothing is written, a retry of a published revision too. Without the field nothing is compared.",
        }),
      ),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the draft, the latest package and the package of this call",
      body: closed({
        draft: LockedDraft,
        published: ConclusionPackage,
        package: ConclusionPackage,
      }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

// ED-PREDANO-STUDENT-OSVRT-SRV (Ductus#2077): bound to the package the teacher was shown, so a
// stale screen never withdraws a newer review.
export const teacherWorkConclusionWithdrawPost = defineRoute({
  id: "teacher.work-conclusion-withdraw.post",
  method: "POST",
  path: "/api/v1/teacher/works/{documentId}/conclusion/withdraw",
  inventory: "app/api/teacher/works/[documentId]/conclusion/withdraw/route.ts",
  access: "course_teacher",
  summary:
    "Withdraws the published closing review: exactly {expectedPackageId}, the id of the published package as teacher.work-conclusion-draft.get answered it, at most 1 KiB, sent as application/json. Afterwards the student reads the same 404 as before the first publication, in the review and in its export, and is told of the withdrawal (notifications.work-conclusions.list.get); the teachers read published null. Every draft keeps its text; a draft that was published as a package takes a new revision, so a late repeat of that publication is 409. Publishing again, the same text included, makes a new package. The same withdrawal again answers the same and adds nothing. Nothing published, another package published since and an unknown id are 409 and nothing is written. A review can be withdrawn also when the submission was withdrawn or returned. Any teacher of the work may withdraw, whoever published; everyone else reads 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({ expectedPackageId: Uuid }),
  },
  responses: [
    {
      status: 200,
      description: "the own draft with its revision and no published package",
      body: TeacherConclusionState,
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

const EXPORT_HEADERS = ["content-disposition", "cache-control"];

export const teacherWorkConclusionExportGet = defineRoute({
  id: "teacher.work-conclusion-export.get",
  method: "GET",
  path: "/api/v1/teacher/works/{documentId}/conclusion/export",
  inventory: "app/api/teacher/works/[documentId]/conclusion/export/route.ts",
  access: "course_teacher",
  summary:
    "Downloads the latest published package of the closing review as a JSON file (zavrsni-osvrt-v{version}.json): only the published fields (format, work, package id, version, text, instant, SHA-256 of the text), never a draft, a draft revision, the author or a grade. Before the first publication 404. Only a teacher of the work; everyone else reads the same 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the published fields as a file",
      body: ConclusionExport,
      headers: EXPORT_HEADERS,
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const studentWorkConclusionExportGet = defineRoute({
  id: "student.work-conclusion-export.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/conclusion/export",
  inventory: "app/api/works/[documentId]/conclusion/export/route.ts",
  access: "student_owner",
  summary:
    "Downloads the latest published closing review of the caller's own work as a JSON file (zavrsni-osvrt-v{version}.json): only the published fields (format, work, package id, version, text, instant, SHA-256 of the text), never a draft, the author, an earlier package or a grade. Before the first publication 404, the same answer as for a teacher, another student, an unknown work and a malformed id.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the published fields as a file",
      body: ConclusionExport,
      headers: EXPORT_HEADERS,
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const workConclusionRoutes = [
  teacherWorkConclusionGet,
  teacherWorkConclusionPut,
  teacherWorkConclusionForSubmissionPut,
  teacherWorkConclusionPublishPost,
  teacherWorkConclusionPublishForSubmissionPost,
  studentWorkConclusionGet,
  teacherWorkConclusionDraftGet,
  teacherWorkConclusionDraftPut,
  teacherWorkConclusionPackagesPost,
  teacherWorkConclusionWithdrawPost,
  teacherWorkConclusionExportGet,
  studentWorkConclusionExportGet,
] as const;
