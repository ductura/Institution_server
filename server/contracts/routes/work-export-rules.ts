import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

// LEKTA-IZVOZ-VERZIJE (DAN-1677, attack plan Ductus#2089, addition 2): what is known about the
// rules an export of one version follows, so that a reader learns why Word and ODT are not
// offered. The exports decide for themselves and answer 503 without a record; this route only
// says the reason. It names no profile, release, time or submission. Another's, an unknown or
// a malformed work, a practice work and a version the exports do not show are the same 404 (C-23).

const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
/** isDocumentId: 1 to 256 code points, trimmed, no control character (as work-export-docx.ts). */
const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)(?![\\s\\S])`,
});

export const workExportRulesGet = defineRoute({
  id: "work.export-rules.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/export/rules",
  inventory: "app/api/works/[documentId]/export/rules/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "What is known about the formatting rules that an export of one version of a work follows, for the readers of work.export.get. in_force: the rules of now, or the ones recorded when the version was submitted; found: a version submitted earlier, exported by the rules that were there when recording began; not_recorded: its rules were never recorded, so the DOCX, ODT and PDF exports answer 503 and only work.export-text.get gives its text. versionId is a revision from work.versions.get; without it the answer is about the newest version, as for the exports. The answer holds for this moment and the exports decide for themselves. It gives no text and writes no access log. Another's, an unknown or a malformed work, and a version the exports do not show, return 404.",
  request: {
    params: closed({ documentId: WorkId }),
    query: closed({
      versionId: Type.Optional(Type.String({ pattern: "^[1-9][0-9]{0,15}$" })),
    }),
  },
  responses: [
    {
      status: 200,
      description: "what is known about the rules of the version",
      body: closed({
        rules: Type.Union([
          Type.Literal("in_force"),
          Type.Literal("found"),
          Type.Literal("not_recorded"),
        ]),
      }),
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const workExportRulesRoutes = [workExportRulesGet] as const;
