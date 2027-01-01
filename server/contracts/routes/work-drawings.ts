import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { WorkId } from "./collaboration.ts";
import { MUTATION_GUARD } from "./shared.ts";

// PRILOG-CRTEZ-VERZIJE-SRV (Ductus#2074): technical drawings of a work as
// versioned attachments, DWG, DXF, SVG, PDF or PNG, each version with the image
// shown for it (PDF, PNG or SVG), who added it, when and a summary
// (docs/contracts/work-drawings-v1.md).

const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 16 * 1024 * 1024;
const MAX_SEPARATE_PREVIEW_BYTES = 8 * 1024 * 1024;
const base64Length = (bytes: number): number => 4 * Math.ceil(bytes / 3);
const BASE64_OPTIONS = { minLength: 4, pattern: "^[A-Za-z0-9+/]+={0,2}(?![\\s\\S])" };
const Uuid = Type.String({ pattern: "^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$" });
const Sha256 = Type.String({ pattern: "^[0-9a-f]{64}$" });
const Instant = Type.String({ format: "date-time" });
const MediaType = Type.Union(
  ["image/vnd.dwg", "image/vnd.dxf", "image/svg+xml", "application/pdf", "image/png"].map((value) =>
    Type.Literal(value),
  ),
);
const PreviewType = Type.Union(
  ["image/svg+xml", "application/pdf", "image/png"].map((value) => Type.Literal(value)),
);
const FileName = Type.String({ minLength: 1, maxLength: 255 });
const Title = Type.String({ minLength: 1, maxLength: 200 });
const Summary = Type.String({ minLength: 1, maxLength: 500 });
const ContentBase64 = Type.String({ ...BASE64_OPTIONS, maxLength: base64Length(MAX_FILE_BYTES) });
const PreviewBase64 = Type.String({
  ...BASE64_OPTIONS,
  maxLength: base64Length(MAX_SEPARATE_PREVIEW_BYTES),
});
const Version = closed({
  versionId: Uuid,
  version: Type.Integer({ minimum: 1, maximum: 100 }),
  summary: Type.Union([Summary, Type.Null()]),
  authorId: Uuid,
  createdAt: Instant,
  file: closed({
    fileName: FileName,
    mediaType: MediaType,
    byteSize: Type.Integer({ minimum: 1, maximum: MAX_FILE_BYTES }),
    sha256: Sha256,
  }),
  preview: closed({
    mediaType: PreviewType,
    byteSize: Type.Integer({ minimum: 1, maximum: MAX_PREVIEW_BYTES }),
    sha256: Sha256,
    sameAsFile: Type.Boolean(),
  }),
});
const Drawing = closed({
  drawingId: Uuid,
  title: Title,
  createdAt: Instant,
  versions: Type.Array(Version, { minItems: 1, maxItems: 100 }),
});
const WriteBody = closed({ drawing: Drawing, created: Type.Boolean() });
const ListBody = closed({ drawings: Type.Array(Drawing, { maxItems: 50 }) });
const UPLOAD_FIELDS = {
  fileName: FileName,
  contentBase64: ContentBase64,
  previewBase64: Type.Union([PreviewBase64, Type.Null()]),
};
const MAX_BODY_BYTES =
  base64Length(MAX_FILE_BYTES) + base64Length(MAX_SEPARATE_PREVIEW_BYTES) + 16 * 1024;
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

export const studentWorkDrawingsPost = defineRoute({
  id: "student.work-drawings.post",
  method: "POST",
  path: "/api/v1/student/assignments/{assignmentId}/drawings",
  inventory: "app/api/student/assignments/[assignmentId]/drawings/route.ts",
  access: "student_owner",
  summary:
    "Record a new drawing of the caller's own work with its first version: title, optional summary, the file (DWG, DXF, SVG, PDF or PNG, up to 16 MiB as standard Base64; SVG up to 512 KiB) and, for DWG and DXF, the image shown for it (PDF, PNG or SVG up to 8 MiB; previewBase64). A PDF, PNG or SVG is its own image and takes previewBase64 null. The server derives every type from the file name and the bytes, removes PNG metadata and stores only a sanitized SVG. The same file and image again in the same work return the existing drawing unchanged (created false). While the work has a live submission: 409 already_submitted.",
  request: {
    params: closed({ assignmentId: Uuid }),
    body: closed({
      title: Title,
      summary: Type.Union([Summary, Type.Null()]),
      ...UPLOAD_FIELDS,
    }),
    contentType: "application/json",
    maxBodyBytes: MAX_BODY_BYTES,
  },
  responses: [
    {
      status: 200,
      description: "the drawing with its version history",
      headers: ["cache-control"],
      body: WriteBody,
    },
  ],
  errors: WRITE_ERRORS,
});

export const studentWorkDrawingVersionsPost = defineRoute({
  id: "student.work-drawing-versions.post",
  method: "POST",
  path: "/api/v1/student/drawings/{drawingId}/versions",
  inventory: "app/api/student/drawings/[drawingId]/versions/route.ts",
  access: "student_owner",
  summary:
    "Record the next version of an own drawing: expectedVersion names the newest version being changed (any other is 409 conflict), a summary of what changed, the file and its image as for a new drawing. Earlier versions are kept. Repeating the version just recorded returns it unchanged (created false). While the work has a live submission: 409 already_submitted.",
  request: {
    params: closed({ drawingId: Uuid }),
    body: closed({
      expectedVersion: Type.Integer({ minimum: 1, maximum: 99 }),
      summary: Summary,
      ...UPLOAD_FIELDS,
    }),
    contentType: "application/json",
    maxBodyBytes: MAX_BODY_BYTES,
  },
  responses: [
    {
      status: 200,
      description: "the drawing with its version history",
      headers: ["cache-control"],
      body: WriteBody,
    },
  ],
  errors: [...WRITE_ERRORS, error(409, "conflict")],
});

export const studentWorkDrawingsGet = defineRoute({
  id: "student.work-drawings.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/drawings",
  inventory: "app/api/student/assignments/[assignmentId]/drawings/route.ts",
  access: "student_owner",
  summary:
    "The drawings of the caller's own work, oldest first, each with every version newest first: who added it, when, its summary, its file and the image shown for it.",
  request: { params: closed({ assignmentId: Uuid }) },
  responses: [
    {
      status: 200,
      description: "the drawings and their version history",
      headers: ["cache-control"],
      body: ListBody,
    },
  ],
  errors: READ_ERRORS,
});

export const teacherWorkDrawingsGet = defineRoute({
  id: "teacher.work-drawings.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/students/{studentId}/drawings",
  inventory: "app/api/teacher/assignments/[assignmentId]/students/[studentId]/drawings/route.ts",
  access: "course_teacher",
  summary:
    "The drawings of a student's work with their version history, for a reader of the work (teacher of the course or seminar group, mentor). A student, assignment or relation the caller has no access to returns 404.",
  request: { params: closed({ assignmentId: Uuid, studentId: Uuid }) },
  responses: [
    {
      status: 200,
      description: "the drawings and their version history",
      headers: ["cache-control"],
      body: ListBody,
    },
  ],
  errors: READ_ERRORS,
});

export const workDrawingPreviewGet = defineRoute({
  id: "work.work-drawing-preview.get",
  method: "GET",
  path: "/api/v1/work-drawing-versions/{versionId}/preview",
  inventory: "app/api/work-drawing-versions/[versionId]/preview/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The image shown for one version of a drawing (PDF, PNG or SVG) as standard Base64, for the student of the work or a reader of it, after verification of the stored bytes. A DWG or DXF is never drawn; this is its uploaded image. An unknown or inaccessible version returns 404.",
  request: { params: closed({ versionId: Uuid }) },
  responses: [
    {
      status: 200,
      description: "the version and the verified bytes of its image",
      headers: ["cache-control"],
      body: closed({
        drawingId: Uuid,
        version: Version,
        previewBase64: Type.String({
          ...BASE64_OPTIONS,
          maxLength: base64Length(MAX_PREVIEW_BYTES),
        }),
      }),
    },
  ],
  errors: READ_ERRORS,
});

export const workDrawingFileGet = defineRoute({
  id: "work.work-drawing-file.get",
  method: "GET",
  path: "/api/v1/work-drawing-versions/{versionId}/file",
  inventory: "app/api/work-drawing-versions/[versionId]/file/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The file of one version of a drawing (DWG, DXF, SVG, PDF or PNG) as standard Base64, for download by the student of the work or a reader of it, after verification of the stored bytes. An unknown or inaccessible version returns 404.",
  request: { params: closed({ versionId: Uuid }) },
  responses: [
    {
      status: 200,
      description: "the version and the verified bytes of its file",
      headers: ["cache-control"],
      body: closed({ drawingId: Uuid, version: Version, contentBase64: ContentBase64 }),
    },
  ],
  errors: READ_ERRORS,
});

/** The most versions one work has: 50 drawings with 100 versions each. */
const MAX_VERSIONS_OF_WORK = 5_000;

// R-11: the replay shows a drawing as it was at that point of the record. The
// place is the server's (app.read_replay_drawing_versions, 20270101130000).
export const replayDrawingVersionsGet = defineRoute({
  id: "work.replay-drawing-versions.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/replay-drawing-versions",
  inventory: "app/api/works/[documentId]/replay-drawing-versions/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The versions of the work's drawings in the order the server recorded them, each with its place in the record the replay shows: afterSegmentHash names the last segment of that record received before the version, null when the version came before the first one. The place follows the order of receipt by the server, so a segment written without a connection and received later stands after the version. No time is sent. The image opens through work.work-drawing-preview.get with versionId. In a shared work only the drawings of the student the work is kept under are listed. The list is empty when the work has no drawing. The student of the work and its reader get the same list; everyone else, an unknown and a malformed work get one 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the versions with their places, possibly none",
      headers: ["cache-control"],
      body: closed({
        drawingVersions: Type.Array(
          closed({
            afterSegmentHash: Type.Union([Sha256, Type.Null()]),
            drawingId: Uuid,
            versionId: Uuid,
            title: Title,
            version: Type.Integer({ minimum: 1, maximum: 100 }),
            summary: Type.Union([Summary, Type.Null()]),
            preview: closed({
              mediaType: PreviewType,
              byteSize: Type.Integer({ minimum: 1, maximum: MAX_PREVIEW_BYTES }),
              sha256: Sha256,
            }),
          }),
          { maxItems: MAX_VERSIONS_OF_WORK },
        ),
      }),
    },
  ],
  errors: READ_ERRORS,
});

export const workDrawingRoutes = [
  studentWorkDrawingsPost,
  studentWorkDrawingVersionsPost,
  studentWorkDrawingsGet,
  teacherWorkDrawingsGet,
  workDrawingPreviewGet,
  workDrawingFileGet,
  replayDrawingVersionsGet,
] as const;
