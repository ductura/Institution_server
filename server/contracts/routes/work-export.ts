import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";
import { ExportHighlights, UncitedInLiterature } from "./work-export-docx.ts";

const Hash = Type.String({ pattern: "^[0-9a-f]{64}$" });
const output = {
  filename: Type.Literal("rad.pdf"),
  pdfBase64: Type.String({ pattern: "^JVBERi0[A-Za-z0-9+/]*={0,2}$" }),
  outputSha256: Hash,
};

const workExportPdfGet = defineRoute({
  id: "work.export-pdf.get",
  method: "GET",
  path: "/api/v1/assignments/{assignmentId}/works/{documentId}/export/pdf",
  inventory: "app/api/assignments/[assignmentId]/works/[documentId]/export/pdf/route.ts",
  access: "signed_in",
  summary:
    "Download the submitted or last saved revision as the owner or supervising teacher. The report hash is present only for certified bytes.",
  request: {
    params: closed({
      assignmentId: Type.String({
        pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
      }),
      documentId: Type.String({ minLength: 1, maxLength: 512 }),
    }),
  },
  responses: [
    {
      status: 200,
      description: "Generated work export",
      headers: ["cache-control"],
      body: Type.Union([
        closed({
          ...output,
          format: Type.Literal("pdf"),
          reportHash: Type.Null(),
          docxBase64: Type.String({ pattern: "^UEsD[A-Za-z0-9+/]*={0,2}$" }),
          noticeKey: Type.Literal("workExport.plainPdf"),
        }),
        closed({ ...output, format: Type.Literal("pdfa-2u"), reportHash: Hash }),
      ]),
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

/** ED-POB-106: the same PDF with the uncited sources the student picked, as the DOCX does. */
const workExportPdfWithUncitedGet = defineRoute({
  id: "work.export-pdf-with-uncited.get",
  method: "GET",
  path: "/api/v1/assignments/{assignmentId}/works/{documentId}/export/pdf/with-uncited",
  inventory:
    "app/api/assignments/[assignmentId]/works/[documentId]/export/pdf/with-uncited/route.ts",
  access: "signed_in",
  summary:
    "The answer of work.export-pdf.get, for the same readers, whose literature also lists sources of the work that no citation names, picked in uncited, printed as work.export-with-uncited.get prints them.",
  request: {
    params: workExportPdfGet.request.params,
    query: closed({ uncited: UncitedInLiterature }),
  },
  responses: workExportPdfGet.responses,
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

/** ED-POB-115: the same PDF with the student's choices, as work.export-choice.get has the DOCX. */
const workExportPdfChoiceGet = defineRoute({
  id: "work.export-pdf-choice.get",
  method: "GET",
  path: "/api/v1/assignments/{assignmentId}/works/{documentId}/export/pdf/choice",
  inventory: "app/api/assignments/[assignmentId]/works/[documentId]/export/pdf/choice/route.ts",
  access: "signed_in",
  summary:
    "The answer of work.export-pdf.get, for the same readers, with the choices of the student. highlights=none leaves out the colors of the marker and nothing else; uncited is as in work.export-pdf-with-uncited.get.",
  request: {
    params: workExportPdfGet.request.params,
    query: closed({
      highlights: Type.Optional(ExportHighlights),
      uncited: Type.Optional(UncitedInLiterature),
    }),
  },
  responses: workExportPdfGet.responses,
  errors: workExportPdfWithUncitedGet.errors,
});

export const workExportRoutes = [
  workExportPdfGet,
  workExportPdfWithUncitedGet,
  workExportPdfChoiceGet,
] as const;
