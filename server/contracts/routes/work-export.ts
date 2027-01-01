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

/**
 * ED-POB-161: the PDF for printing. A route of its own, since a new query parameter on a published
 * route breaks its clients. No handler yet (CONTRACT_ONLY).
 */
const RANGE = "[1-9][0-9]{0,3}(?:-[1-9][0-9]{0,3})?";
const workExportPdfPrintGet = defineRoute({
  id: "work.export-pdf-print.get",
  method: "GET",
  path: "/api/v1/assignments/{assignmentId}/works/{documentId}/export/pdf/print",
  inventory: "app/api/assignments/[assignmentId]/works/[documentId]/export/pdf/print/route.ts",
  access: "signed_in",
  summary:
    "The PDF of work.export-pdf.get for printing, for the same readers. It is never PDF/A and carries no report hash. A submitted version never takes the draft mark.",
  request: {
    params: workExportPdfGet.request.params,
    query: closed({
      highlights: Type.Optional(ExportHighlights),
      uncited: Type.Optional(UncitedInLiterature),
      mark: Type.Optional(
        Type.Literal("draft", {
          description: "The draft mark on every page; the server gives its text.",
        }),
      ),
      pages: Type.Optional(
        Type.String({
          pattern: `^${RANGE}(?:,${RANGE}){0,49}$`,
          maxLength: 499,
          description:
            "Physical pages from 1, as 2-5,8. Each page is printed once, in document order. A page past the end of the work or a range that ends before it starts is 422.",
        }),
      ),
      pagesPerSheet: Type.Optional(Type.Union([Type.Literal("1"), Type.Literal("2")])),
      comments: Type.Optional(
        Type.Union([Type.Literal("true"), Type.Literal("false")], {
          description:
            "true adds the comments the reader may read in the work anyway, never the private notes of another person. Without it there are none.",
        }),
      ),
    }),
  },
  responses: [
    {
      status: 200,
      description: "The PDF for printing",
      headers: ["cache-control"],
      body: closed({
        ...output,
        format: Type.Literal("pdf"),
        reportHash: Type.Null(),
        mark: Type.Union([Type.Literal("draft"), Type.Null()], {
          description:
            "The mark the PDF has; null for a submitted version, also when it was asked.",
        }),
        documentPages: Type.Integer({
          minimum: 1,
          description: "All the pages of the work, before pages and pagesPerSheet are applied.",
        }),
        pageCount: Type.Integer({
          minimum: 1,
          description: "The pages of this file: with two pages per sheet, its sheets.",
        }),
      }),
    },
  ],
  errors: workExportPdfWithUncitedGet.errors,
});

export const workExportRoutes = [
  workExportPdfGet,
  workExportPdfWithUncitedGet,
  workExportPdfChoiceGet,
  workExportPdfPrintGet,
] as const;
