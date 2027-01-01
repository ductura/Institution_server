import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error, REQUEST_ID_PATTERN } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// SRV-PRILOZI-ISTR (Ductus#2071): the research attachments of a work, a data set, a
// questionnaire or code, with their description, the reference derived from it and the
// package of the submission (docs/contracts/research-attachments-v1.md).

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_BASE64_LENGTH = 4 * Math.ceil(MAX_FILE_BYTES / 3);
const BASE64_OPTIONS = { minLength: 4, pattern: "^[A-Za-z0-9+/]+={0,2}(?![\\s\\S])" };
const Uuid = Type.String({ pattern: "^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$" });
const AttachmentId = Type.String({ pattern: REQUEST_ID_PATTERN });
const Sha256 = Type.String({ pattern: "^[0-9a-f]{64}$" });
const Kind = Type.Union([
  Type.Literal("dataset"),
  Type.Literal("questionnaire"),
  Type.Literal("code"),
]);
const MediaType = Type.Union(
  [
    "text/csv",
    "text/tab-separated-values",
    "text/plain",
    "application/json",
    "application/pdf",
    "application/zip",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.oasis.opendocument.spreadsheet",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ].map((value) => Type.Literal(value)),
);
const FileName = Type.String({ minLength: 1, maxLength: 255 });
const Year = Type.Union([Type.Integer({ minimum: 1900, maximum: 2100 }), Type.Null()]);
// The fields of a description. Requests carry them at the top level of the body (the
// generated validators take no array inside a nested request object); responses nest them.
const DESCRIPTION_FIELDS = {
  title: Type.String({ minLength: 1, maxLength: 300 }),
  authors: Type.Array(Type.String({ minLength: 1, maxLength: 200 }), {
    minItems: 1,
    maxItems: 20,
  }),
  year: Year,
  versionLabel: Type.Union([Type.String({ maxLength: 50 }), Type.Null()]),
  description: Type.Union([Type.String({ maxLength: 2000 }), Type.Null()]),
  license: Type.Union([Type.String({ maxLength: 100 }), Type.Null()]),
  includeInSubmission: Type.Boolean(),
};
const Description = closed(DESCRIPTION_FIELDS);
// Bounds above the longest reference the description allows (20 authors of 200, a title of
// 300, a version of 50: about 4430 characters; two surnames of 200 in the text: about 420).
const Citation = closed({
  reference: Type.String({ minLength: 1, maxLength: 8000 }),
  inText: Type.String({ minLength: 1, maxLength: 1000 }),
});
const ATTACHMENT_FIELDS = {
  attachmentId: AttachmentId,
  kind: Kind,
  fileName: FileName,
  mediaType: MediaType,
  byteSize: Type.Integer({ minimum: 1, maximum: MAX_FILE_BYTES }),
  sha256: Sha256,
  createdAt: Type.String({ format: "date-time" }),
  version: Type.Integer({ minimum: 1, maximum: 1000 }),
  describedAt: Type.String({ format: "date-time" }),
  description: Description,
  citation: Citation,
};
const ResearchAttachment = closed(ATTACHMENT_FIELDS);
const PackagedAttachment = closed({
  attachmentId: AttachmentId,
  kind: Kind,
  fileName: FileName,
  mediaType: MediaType,
  byteSize: Type.Integer({ minimum: 1, maximum: MAX_FILE_BYTES }),
  sha256: Sha256,
  version: Type.Integer({ minimum: 1, maximum: 1000 }),
  description: Description,
  citation: Citation,
});
/** ED-NOV-02-SRV: a file handed in with a thesis, as the package for the repository lists it; its bytes are read by its id. */
export const RepositoryAttachment = closed({
  attachmentId: AttachmentId,
  kind: Kind,
  fileName: FileName,
  mediaType: MediaType,
  byteSize: Type.Integer({ minimum: 1, maximum: MAX_FILE_BYTES }),
  sha256: Sha256,
  title: DESCRIPTION_FIELDS.title,
  authors: DESCRIPTION_FIELDS.authors,
  license: DESCRIPTION_FIELDS.license,
});
const SubmissionPackage = closed({
  state: Type.Union([Type.Literal("none"), Type.Literal("pending"), Type.Literal("confirmed")]),
  submittedAt: Type.Union([Type.String({ format: "date-time" }), Type.Null()]),
  manifestSha256: Type.Union([Sha256, Type.Null()]),
  attachments: Type.Array(PackagedAttachment, { maxItems: 50 }),
});
const ListBody = closed({
  attachments: Type.Array(ResearchAttachment, { maxItems: 50 }),
  submission: SubmissionPackage,
});
const READ_ERRORS = [
  error(401, "unauthorized"),
  error(404, "not_found"),
  error(503, "unavailable"),
];
const WRITE_ERRORS = [
  ...READ_ERRORS,
  ...MUTATION_GUARD,
  error(400, "invalid_json"),
  error(409, "already_submitted"),
  error(415, "unsupported_media_type"),
  error(422, "invalid_input"),
];

export const studentResearchAttachmentsPost = defineRoute({
  id: "student.research-attachments.post",
  method: "POST",
  path: "/api/v1/student/assignments/{assignmentId}/research-attachments",
  inventory: "app/api/student/assignments/[assignmentId]/research-attachments/route.ts",
  access: "student_owner",
  summary:
    "Upload a research attachment of the caller's own work (data set, questionnaire or code, up to 10 MiB as standard Base64) with its description fields (title, authors, year, versionLabel, description, license, includeInSubmission). The server derives the file type from the extension and checks the bytes. Repeating the same bytes in the same work returns the existing attachment unchanged. While the work has a live submission the package is fixed: 409 already_submitted.",
  request: {
    params: closed({ assignmentId: Uuid }),
    body: closed({
      kind: Kind,
      fileName: FileName,
      contentBase64: Type.String({ ...BASE64_OPTIONS, maxLength: MAX_BASE64_LENGTH }),
      ...DESCRIPTION_FIELDS,
    }),
    contentType: "application/json",
    maxBodyBytes: MAX_BASE64_LENGTH + 16 * 1024,
  },
  responses: [
    {
      status: 200,
      description: "the recorded research attachment",
      headers: ["cache-control"],
      body: closed({ attachment: ResearchAttachment, created: Type.Boolean() }),
    },
  ],
  errors: WRITE_ERRORS,
});

export const studentResearchAttachmentsGet = defineRoute({
  id: "student.research-attachments.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/research-attachments",
  inventory: "app/api/student/assignments/[assignmentId]/research-attachments/route.ts",
  access: "student_owner",
  summary:
    "The research attachments of the caller's own work with their newest description and reference, and the package of the live submission: the attachments included at the time of the submission request, with the SHA-256 of their manifest.",
  request: { params: closed({ assignmentId: Uuid }) },
  responses: [
    {
      status: 200,
      description: "the attachments and the submission package",
      headers: ["cache-control"],
      body: ListBody,
    },
  ],
  errors: READ_ERRORS,
});

export const studentResearchAttachmentPut = defineRoute({
  id: "student.research-attachment.put",
  method: "PUT",
  path: "/api/v1/student/research-attachments/{attachmentId}",
  inventory: "app/api/student/research-attachments/[attachmentId]/route.ts",
  access: "student_owner",
  summary:
    "Record the next description of an own research attachment. expectedVersion names the version being changed; any other than the newest is 409 conflict. The file itself never changes. While the work has a live submission: 409 already_submitted.",
  request: {
    params: closed({ attachmentId: AttachmentId }),
    body: closed({
      expectedVersion: Type.Integer({ minimum: 1, maximum: 1000 }),
      ...DESCRIPTION_FIELDS,
    }),
    contentType: "application/json",
    maxBodyBytes: 16 * 1024,
  },
  responses: [
    {
      status: 200,
      description: "the attachment with its new description",
      headers: ["cache-control"],
      body: closed({ attachment: ResearchAttachment }),
    },
  ],
  errors: [...WRITE_ERRORS, error(409, "conflict")],
});

export const researchAttachmentGet = defineRoute({
  id: "work.research-attachment.get",
  method: "GET",
  path: "/api/v1/research-attachments/{attachmentId}",
  inventory: "app/api/research-attachments/[attachmentId]/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "Read a research attachment and its bytes as standard Base64, for the student of the work or a reader of it (teacher, mentor), after verification of the stored bytes. An unknown or inaccessible attachment returns 404.",
  request: { params: closed({ attachmentId: AttachmentId }) },
  responses: [
    {
      status: 200,
      description: "the attachment and its verified bytes",
      headers: ["cache-control"],
      body: closed({
        attachment: ResearchAttachment,
        contentBase64: Type.String({ ...BASE64_OPTIONS, maxLength: MAX_BASE64_LENGTH }),
      }),
    },
  ],
  errors: READ_ERRORS,
});

export const teacherResearchAttachmentsGet = defineRoute({
  id: "teacher.research-attachments.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/students/{studentId}/research-attachments",
  inventory:
    "app/api/teacher/assignments/[assignmentId]/students/[studentId]/research-attachments/route.ts",
  access: "course_teacher",
  summary:
    "The research attachments of a student's work and the package of the submission, for a reader of the work (teacher of the course or seminar group, mentor). The package is shown once the submission is confirmed; before that its state is none. A student, assignment or relation the caller has no access to returns 404.",
  request: { params: closed({ assignmentId: Uuid, studentId: Uuid }) },
  responses: [
    {
      status: 200,
      description: "the attachments and the submission package",
      headers: ["cache-control"],
      body: ListBody,
    },
  ],
  errors: READ_ERRORS,
});

export const researchAttachmentRoutes = [
  studentResearchAttachmentsPost,
  studentResearchAttachmentsGet,
  studentResearchAttachmentPut,
  researchAttachmentGet,
  teacherResearchAttachmentsGet,
] as const;
