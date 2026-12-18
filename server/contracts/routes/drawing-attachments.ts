import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// PRILOG-CRTEZ-VERZIJE-SRV: the drawings of a work, versioned DWG, DXF, SVG, PDF or PNG
// files; each version records who, when and a short summary and may carry an exported
// display image (SVG, PDF or PNG) for the browser (docs/contracts/drawing-attachments-v1.md).
// The server derives the format from the bytes, never from the extension or a media type.

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_DISPLAY_BYTES = 5 * 1024 * 1024;
const MAX_BASE64_LENGTH = 4 * Math.ceil(MAX_FILE_BYTES / 3);
const MAX_DISPLAY_BASE64_LENGTH = 4 * Math.ceil(MAX_DISPLAY_BYTES / 3);
const BASE64_OPTIONS = { minLength: 4, pattern: "^[A-Za-z0-9+/]+={0,2}(?![\\s\\S])" };
const Uuid = Type.String({ pattern: "^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$" });
const VersionParam = Type.String({ pattern: "^(?:[1-9][0-9]?|100)$" });
const Sha256 = Type.String({ pattern: "^[0-9a-f]{64}$" });
const Format = Type.Union(["dwg", "dxf", "svg", "pdf", "png"].map((value) => Type.Literal(value)));
const DisplayFormat = Type.Union(["svg", "pdf", "png"].map((value) => Type.Literal(value)));
const MediaType = Type.Union(
  ["image/vnd.dwg", "image/vnd.dxf", "image/svg+xml", "application/pdf", "image/png"].map((value) =>
    Type.Literal(value),
  ),
);
const DisplayMediaType = Type.Union(
  ["image/svg+xml", "application/pdf", "image/png"].map((value) => Type.Literal(value)),
);
const FileName = Type.String({ minLength: 1, maxLength: 255 });
const Title = Type.String({ minLength: 1, maxLength: 200 });
const Summary = Type.String({ minLength: 1, maxLength: 500 });
const Version = Type.Integer({ minimum: 1, maximum: 100 });
const Display = closed({
  format: DisplayFormat,
  mediaType: DisplayMediaType,
  byteSize: Type.Integer({ minimum: 1, maximum: MAX_DISPLAY_BYTES }),
  sha256: Sha256,
});
const DrawingVersion = closed({
  version: Version,
  fileName: FileName,
  format: Format,
  mediaType: MediaType,
  byteSize: Type.Integer({ minimum: 1, maximum: MAX_FILE_BYTES }),
  sha256: Sha256,
  display: Type.Union([Display, Type.Null()]),
  summary: Summary,
  recordedBy: Uuid,
  recordedAt: Type.String({ format: "date-time" }),
});
const DrawingHead = closed({
  drawingId: Uuid,
  title: Title,
  createdAt: Type.String({ format: "date-time" }),
});
const Drawing = closed({
  drawingId: Uuid,
  title: Title,
  createdAt: Type.String({ format: "date-time" }),
  versions: Type.Array(DrawingVersion, { minItems: 1, maxItems: 100 }),
});
const ListBody = closed({ drawings: Type.Array(Drawing, { maxItems: 50 }) });
const WriteBody = closed({
  drawing: DrawingHead,
  version: DrawingVersion,
  created: Type.Boolean(),
});
// The files of a version. The display image is optional: null for none.
const VERSION_FIELDS = {
  fileName: FileName,
  contentBase64: Type.String({ ...BASE64_OPTIONS, maxLength: MAX_BASE64_LENGTH }),
  displayContentBase64: Type.Union([
    Type.String({ ...BASE64_OPTIONS, maxLength: MAX_DISPLAY_BASE64_LENGTH }),
    Type.Null(),
  ]),
  summary: Summary,
};
const MAX_BODY_BYTES = MAX_BASE64_LENGTH + MAX_DISPLAY_BASE64_LENGTH + 16 * 1024;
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

export const studentDrawingsPost = defineRoute({
  id: "student.drawings.post",
  method: "POST",
  path: "/api/v1/student/assignments/{assignmentId}/drawings",
  inventory: "app/api/student/assignments/[assignmentId]/drawings/route.ts",
  access: "student_owner",
  summary:
    "Upload a new drawing of the caller's own work with its first version: the file (DWG, DXF, SVG, PDF or PNG, up to 10 MiB as standard Base64), an optional display image (SVG, PDF or PNG, up to 5 MiB; null for none), a title and a short summary. The server derives each format from the bytes; the file name must end in the extension of that format. An SVG that can run script or load anything outside itself is refused. Repeating the same title and bytes returns the existing drawing unchanged (created false). At most 50 drawings and 500 MiB per work. While the work has a live submission: 409 already_submitted.",
  request: {
    params: closed({ assignmentId: Uuid }),
    body: closed({ title: Title, ...VERSION_FIELDS }),
    contentType: "application/json",
    maxBodyBytes: MAX_BODY_BYTES,
  },
  responses: [
    {
      status: 200,
      description: "the drawing and its first version",
      headers: ["cache-control"],
      body: WriteBody,
    },
  ],
  errors: WRITE_ERRORS,
});

export const studentDrawingsGet = defineRoute({
  id: "student.drawings.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/drawings",
  inventory: "app/api/student/assignments/[assignmentId]/drawings/route.ts",
  access: "student_owner",
  summary:
    "The drawings of the caller's own work, each with every version, oldest first: who recorded it, when, the summary, the file and the display image when there is one.",
  request: { params: closed({ assignmentId: Uuid }) },
  responses: [
    {
      status: 200,
      description: "the drawings and their versions",
      headers: ["cache-control"],
      body: ListBody,
    },
  ],
  errors: READ_ERRORS,
});

export const studentDrawingVersionsPost = defineRoute({
  id: "student.drawing-versions.post",
  method: "POST",
  path: "/api/v1/student/drawings/{drawingId}/versions",
  inventory: "app/api/student/drawings/[drawingId]/versions/route.ts",
  access: "student_owner",
  summary:
    "Record the next version of an own drawing, with the same file and display rules as a new drawing. expectedVersion names the version being changed; any other than the newest is 409 conflict. Repeating the bytes of the newest version returns it unchanged (created false). Versions are never changed or deleted; at most 100 per drawing. While the work has a live submission: 409 already_submitted.",
  request: {
    params: closed({ drawingId: Uuid }),
    body: closed({ expectedVersion: Version, ...VERSION_FIELDS }),
    contentType: "application/json",
    maxBodyBytes: MAX_BODY_BYTES,
  },
  responses: [
    {
      status: 200,
      description: "the drawing and its new version",
      headers: ["cache-control"],
      body: WriteBody,
    },
  ],
  errors: [...WRITE_ERRORS, error(409, "conflict")],
});

export const teacherDrawingsGet = defineRoute({
  id: "teacher.drawings.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/students/{studentId}/drawings",
  inventory: "app/api/teacher/assignments/[assignmentId]/students/[studentId]/drawings/route.ts",
  access: "course_teacher",
  summary:
    "The drawings of a student's work with every version, for a reader of the work (teacher of the course or seminar group, mentor). A student, assignment or relation the caller has no access to returns 404.",
  request: { params: closed({ assignmentId: Uuid, studentId: Uuid }) },
  responses: [
    {
      status: 200,
      description: "the drawings and their versions",
      headers: ["cache-control"],
      body: ListBody,
    },
  ],
  errors: READ_ERRORS,
});

export const drawingFileGet = defineRoute({
  id: "work.drawing-file.get",
  method: "GET",
  path: "/api/v1/drawings/{drawingId}/versions/{version}/file",
  inventory: "app/api/drawings/[drawingId]/versions/[version]/file/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The file of one version of a drawing as standard Base64, exactly as it was uploaded, for the student of the work or a reader of it, after verification of the stored bytes. A DWG is never converted. An unknown or inaccessible drawing or version returns 404.",
  request: { params: closed({ drawingId: Uuid, version: VersionParam }) },
  responses: [
    {
      status: 200,
      description: "the version and its verified file",
      headers: ["cache-control"],
      body: closed({
        drawing: DrawingHead,
        version: DrawingVersion,
        contentBase64: Type.String({ ...BASE64_OPTIONS, maxLength: MAX_BASE64_LENGTH }),
      }),
    },
  ],
  errors: READ_ERRORS,
});

export const drawingDisplayGet = defineRoute({
  id: "work.drawing-display.get",
  method: "GET",
  path: "/api/v1/drawings/{drawingId}/versions/{version}/display",
  inventory: "app/api/drawings/[drawingId]/versions/[version]/display/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The display image of one version of a drawing (SVG, PDF or PNG) as standard Base64, for the student of the work or a reader of it, after verification of the stored bytes. A version without a display image, or an unknown or inaccessible one, returns 404.",
  request: { params: closed({ drawingId: Uuid, version: VersionParam }) },
  responses: [
    {
      status: 200,
      description: "the version and its verified display image",
      headers: ["cache-control"],
      body: closed({
        drawing: DrawingHead,
        version: DrawingVersion,
        contentBase64: Type.String({ ...BASE64_OPTIONS, maxLength: MAX_DISPLAY_BASE64_LENGTH }),
      }),
    },
  ],
  errors: READ_ERRORS,
});

export const drawingAttachmentRoutes = [
  studentDrawingsPost,
  studentDrawingsGet,
  studentDrawingVersionsPost,
  teacherDrawingsGet,
  drawingFileGet,
  drawingDisplayGet,
] as const;
