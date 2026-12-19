import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

// IZVOZ-ODT-SRV (Ductus#2074): the ODT (OpenDocument Text 1.2, which LibreOffice
// opens) of one saved version of a work, for its owner and the teacher of its
// assignment (the readers of work.export.get). It is the same frozen export
// snapshot as the DOCX (SRV-1309), written as ODT with the same blocks:
// headings, lists, footnotes, tables, pictures and formulas. So the same version
// gives the same X-Export-Snapshot-Sha256 as the same version's DOCX, and the same
// bytes and hash while the faculty's rules for the work stay the same (ED-PAPIR-WORD-SRV; see description). The version is named by its revision, as work.versions.get
// lists it; without versionId the newest saved version is exported. Another's,
// an unknown or a malformed work, and an unknown version, are the same 404 (C-23).
// work.export.get is not widened: a new format there would change its contract.

const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
/** isDocumentId: 1 to 256 code points, trimmed, no control character (as work-export-docx.ts). */
const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)(?![\\s\\S])`,
});

export const workExportOdtGet = defineRoute({
  id: "work.export-odt.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/export/odt",
  inventory: "app/api/works/[documentId]/export/odt/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "Download one saved version of a work as an ODT (OpenDocument Text), rendered from the same frozen export snapshot as work.export.get: the same version gives the same bytes and the same X-Export-Snapshot-Sha256 (the SHA-256 of the snapshot, lowercase hex). versionId is a revision from work.versions.get; without it the newest saved version is exported. A teacher's read writes the access log, as the versions list does. Another's, an unknown or a malformed work, and an unknown version, return 404.",
  description:
    "ED-PAPIR-WORD-SRV: the page of the file (paper size, orientation, margins, font, size and line spacing) follows the faculty's verified rules for the work: the student's choice of rules (unit, another profile, or none) and the institution's Lekta profile. The page enters the export snapshot, so the same version gives the same bytes and the same X-Export-Snapshot-Sha256 only while those rules stay the same (a new choice, profile or package version gives new ones); without a rule the bytes and the hash are those of the A4 export as before.",
  request: {
    params: closed({ documentId: WorkId }),
    query: closed({
      versionId: Type.Optional(Type.String({ pattern: "^[1-9][0-9]{0,15}$" })),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the ODT bytes of the version",
      contentType: "application/vnd.oasis.opendocument.text",
      headers: ["x-export-snapshot-sha256", "content-disposition"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const workExportOdtRoutes = [workExportOdtGet] as const;
