import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";
import { workExportRulesGet } from "./work-export-rules.ts";

// REPRO-OBLIK-LISTA (Ductus#2083): the shape of the page a work is exported on, so that the sheet
// of the replay and of a saved version is the same for its student and its teacher. Only what the
// DOCX of the same version shows anyway: no profile, no rule, no release and not whether the
// student chose the rules (FAK-3-SRV: a teacher must not learn that).
const Centimetres = Type.Number({ minimum: 1, maximum: 5 });

export const PageShape = closed({
  font: Type.String({ minLength: 1, maxLength: 80 }),
  /** In points. */
  size: Type.Number({ minimum: 8, maximum: 24 }),
  /** As a multiple of the line. */
  spacing: Type.Number({ minimum: 1, maximum: 3 }),
  margins: closed({
    top: Centimetres,
    right: Centimetres,
    bottom: Centimetres,
    left: Centimetres,
  }),
  /** intro: from the introduction; all: every page; body: the faculty's rules do not say. */
  numberStart: Type.Union([Type.Literal("intro"), Type.Literal("all"), Type.Literal("body")]),
  numberPosition: Type.Union([Type.Literal("center"), Type.Literal("right")]),
  /** Roman numerals before the introduction. */
  romanFront: Type.Boolean(),
});
export type PageShape = Static<typeof PageShape>;

export const workPageShapeGet = defineRoute({
  id: "work.page-shape.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/page-shape",
  inventory: "app/api/works/[documentId]/page-shape/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The shape of the page that the DOCX of one version of a work has, for the readers of work.export.get, the same for the student and the teacher: font, size in points, line spacing, margins in centimetres and the page numbers. page is null when no faculty rules apply or when the rules of a submitted version were never recorded; the usual A4 page is then shown. It names no profile, rule or release, gives no text and writes no access log. versionId is a revision from work.versions.get; without it the answer is about the newest version. Another's, an unknown or a malformed work, and a version the exports do not show, return 404.",
  request: workExportRulesGet.request,
  responses: [
    {
      status: 200,
      description: "the shape of the page, or null",
      body: closed({ page: Type.Union([PageShape, Type.Null()]) }),
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const workPageShapeRoutes = [workPageShapeGet] as const;
