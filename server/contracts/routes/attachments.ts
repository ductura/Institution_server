import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error, REQUEST_ID_PATTERN } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_BASE64_LENGTH = 4 * Math.ceil(MAX_IMAGE_BYTES / 3);
const BASE64_OPTIONS = {
  minLength: 4,
  pattern: "^[A-Za-z0-9+/]+={0,2}(?![\\s\\S])",
};
const AttachmentFields = {
  attachmentId: Type.String({ pattern: REQUEST_ID_PATTERN }),
  attachmentSha256: Type.String({ pattern: "^[0-9a-f]{64}$" }),
  mediaType: Type.Union([Type.Literal("image/png"), Type.Literal("image/jpeg")]),
  byteSize: Type.Integer({ minimum: 1, maximum: MAX_IMAGE_BYTES }),
  pixelWidth: Type.Union([Type.Integer({ minimum: 1, maximum: 20_000 }), Type.Null()]),
  pixelHeight: Type.Union([Type.Integer({ minimum: 1, maximum: 20_000 }), Type.Null()]),
};
const ERRORS = [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")];

export const workAttachmentPost = defineRoute({
  id: "work.attachments.post",
  method: "POST",
  path: "/api/v1/student/assignments/{assignmentId}/attachments",
  inventory: "app/api/student/assignments/[assignmentId]/attachments/route.ts",
  access: "student_owner",
  summary:
    "Upload a PNG or JPEG of up to 5 MiB with standard Base64. The server derives the type and SHA-256 from the bytes. Repeating the same bytes in the same work returns the existing attachment.",
  request: {
    params: closed({
      assignmentId: Type.String({ pattern: "^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$" }),
    }),
    body: closed({ imageBase64: Type.String(BASE64_OPTIONS) }),
    contentType: "application/json",
    maxBodyBytes: MAX_BASE64_LENGTH + 64,
  },
  responses: [
    {
      status: 200,
      description: "Attachment reference",
      headers: ["cache-control"],
      body: closed({ ...AttachmentFields, created: Type.Boolean() }),
    },
  ],
  errors: [
    ...ERRORS,
    ...MUTATION_GUARD,
    error(400, "invalid_json"),
    error(415, "unsupported_media_type"),
    error(422, "invalid_input"),
  ],
});

export const workAttachmentGet = defineRoute({
  id: "work.attachments.get",
  method: "GET",
  path: "/api/v1/work-attachments/{attachmentId}",
  inventory: "app/api/work-attachments/[attachmentId]/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "Read an attachment as standard Base64 after authorization against the work that owns the attachment and verification of the stored bytes. An unknown or inaccessible attachment returns 404.",
  request: { params: closed({ attachmentId: AttachmentFields.attachmentId }) },
  responses: [
    {
      status: 200,
      description: "Verified image bytes and attachment reference",
      headers: ["cache-control"],
      body: closed({
        ...AttachmentFields,
        imageBase64: Type.String({ ...BASE64_OPTIONS, maxLength: MAX_BASE64_LENGTH }),
      }),
    },
  ],
  errors: ERRORS,
});

// SLIKA-SVG-SRV (Daniel 18. 12. 2026.): an SVG image goes through its own two routes, so the
// mediaType of the two above stays PNG or JPEG for every client written against them.
const SVG_MAX_BYTES = 512 * 1024;
const SVG_MAX_BASE64_LENGTH = 4 * Math.ceil(SVG_MAX_BYTES / 3);
const SvgFields = {
  ...AttachmentFields,
  mediaType: Type.Literal("image/svg+xml"),
  byteSize: Type.Integer({ minimum: 1, maximum: SVG_MAX_BYTES }),
};

export const workAttachmentSvgPost = defineRoute({
  id: "work.attachments-svg.post",
  method: "POST",
  path: "/api/v1/student/assignments/{assignmentId}/attachments/svg",
  inventory: "app/api/student/assignments/[assignmentId]/attachments/svg/route.ts",
  access: "student_owner",
  summary: `Upload an SVG image of up to ${SVG_MAX_BYTES} bytes as {svgBase64}, standard Base64 of UTF-8. The server never keeps the file as it came: it reads it as strict XML (no DTD or entity; only the bare public SVG DOCTYPE is dropped) and writes it again from an allow-list of drawing elements and presentation attributes, leaving out scripts, foreignObject, images, patterns, style sheets, animation, event attributes, every link and CSS url() that does not point to an element of the same file, comments, metadata and other namespaces. removedParts counts what was left out. The stored, hashed and answered bytes are the written file, at most ${SVG_MAX_BYTES} bytes, 10000 elements and nesting 64, and at most 100000 elements drawn when every reference (use, url(#id), a marker per vertex) is counted at the cost of what it names; a reference cycle, or a file it cannot read as one whole SVG within these bounds, is 422 invalid_input. More bytes than the faculty's image limit for the work type, measured on the written file and never above ${SVG_MAX_BYTES}, are 413 body_too_large; a limit that cannot be read is 503 unavailable. pixelWidth and pixelHeight come from width and height in px or user units, else from the viewBox, rounded up, or are null. Repeating the same written bytes in the same work returns the existing attachment. Read it with work.attachments-svg.get; work.attachments.get answers 404 for it.`,
  request: {
    params: closed({
      assignmentId: Type.String({ pattern: "^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$" }),
    }),
    body: closed({ svgBase64: Type.String(BASE64_OPTIONS) }),
    contentType: "application/json",
    maxBodyBytes: SVG_MAX_BASE64_LENGTH + 64,
  },
  responses: [
    {
      status: 200,
      description: "Reference of the sanitized SVG attachment",
      headers: ["cache-control"],
      body: closed({
        ...SvgFields,
        created: Type.Boolean(),
        removedParts: Type.Integer({ minimum: 0 }),
      }),
    },
  ],
  errors: [
    ...ERRORS,
    ...MUTATION_GUARD,
    error(400, "invalid_json"),
    error(415, "unsupported_media_type"),
    error(422, "invalid_input"),
  ],
});

export const workAttachmentSvgGet = defineRoute({
  id: "work.attachments-svg.get",
  method: "GET",
  path: "/api/v1/work-attachments/{attachmentId}/svg",
  inventory: "app/api/work-attachments/[attachmentId]/svg/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "Read a sanitized SVG attachment as standard Base64 after authorization against the work that owns it and verification of the stored bytes. A PNG or JPEG attachment, an unknown or an inaccessible one returns 404.",
  request: { params: closed({ attachmentId: AttachmentFields.attachmentId }) },
  responses: [
    {
      status: 200,
      description: "Verified sanitized SVG bytes and attachment reference",
      headers: ["cache-control"],
      body: closed({
        ...SvgFields,
        svgBase64: Type.String({ ...BASE64_OPTIONS, maxLength: SVG_MAX_BASE64_LENGTH }),
      }),
    },
  ],
  errors: ERRORS,
});

// SL-1 (Daniel 27. 12. 2026.): the student sees the bound of a work before reaching it.
export const workAttachmentsUsageGet = defineRoute({
  id: "work.attachments-usage.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/attachments/usage",
  inventory: "app/api/student/assignments/[assignmentId]/attachments/usage/route.ts",
  access: "student_owner",
  summary:
    "How much of the bound of the caller's own work its images take: usedBytes and count of every stored attachment (PNG, JPEG and SVG), also one no longer in the text, and the bounds maxBytes and maxCount past which an upload is refused. The same bytes added twice count once. In a shared document each member has their own bound and sees only their own attachments. Anyone but the student of the work, and an unknown assignment, get the same 404.",
  request: { params: workAttachmentPost.request.params },
  responses: [
    {
      status: 200,
      description: "Used and allowed space of the attachments of the work",
      headers: ["cache-control"],
      body: closed({
        usedBytes: Type.Integer({ minimum: 0 }),
        count: Type.Integer({ minimum: 0 }),
        maxBytes: Type.Integer({ minimum: 1 }),
        maxCount: Type.Integer({ minimum: 1 }),
      }),
    },
  ],
  errors: ERRORS,
});

export const attachmentRoutes = [
  workAttachmentPost,
  workAttachmentGet,
  workAttachmentSvgPost,
  workAttachmentSvgGet,
  workAttachmentsUsageGet,
] as const;
