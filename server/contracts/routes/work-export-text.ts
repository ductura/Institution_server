import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

// LEKTA-IZVOZ-VERZIJE (DAN-1677, attack plan Ductus#2089): the saved text of one version of a
// work without the faculty's formatting, for its owner and the teacher of its assignment (the
// readers of work.export.get). It needs no rules, so it also answers for a submitted version
// whose rules were not recorded. The ZIP holds rad.json (the exact stored bytes; for a
// submitted version their SHA-256 is the artifact hash of the submission) and rad.txt (the same
// text for reading). A withdrawn or returned version is read by its revision like any other.
// Another's, an unknown or a malformed work, and an unknown version, are the same 404 (C-23).

const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
/** isDocumentId: 1 to 256 code points, trimmed, no control character (as work-export-docx.ts). */
const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)(?![\\s\\S])`,
});

export const workExportTextGet = defineRoute({
  id: "work.export-text.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/export/text",
  inventory: "app/api/works/[documentId]/export/text/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "Download the exact saved text of one version of a work as application/zip (rad-tekst.zip), without the faculty's formatting. The ZIP holds rad.json (the exact stored text; X-Text-SHA256 is its SHA-256 in lowercase hex and, for a submitted version, the submission's artifactSha256) and rad.txt (the same text for reading: pictures are marked, not included). versionId is a revision from work.versions.get; without it the newest saved version is answered. The same version gives the same bytes, whatever rules the work follows. A teacher's read writes the access log, as work.export.get does. Another's, an unknown or a malformed work, and an unknown version, return 404.",
  request: {
    params: closed({ documentId: WorkId }),
    query: closed({
      versionId: Type.Optional(Type.String({ pattern: "^[1-9][0-9]{0,15}$" })),
    }),
  },
  responses: [
    {
      status: 200,
      description: "ZIP bytes (application/zip); the contract format has no binary body",
      headers: ["content-disposition", "cache-control", "x-text-sha256"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const workExportTextRoutes = [workExportTextGet] as const;
