import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";

// SRV-PDF-CITAC: the student's annotations on the PDF of one source of the
// own work (db/main/migrations/20261222220000_source_annotation.sql). Only the
// student of the work; everyone else gets 404. The bounds are
// SOURCE_ANNOTATION_LIMITS of server/domain/source-annotations.
const AnnotationId = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}${END}`,
});
const text = Type.String({
  pattern: `^(?=[\\s\\S]*[^ \\t\\r\\n])(?:${CODE_POINT}|[^\\u0000\\uD800-\\uDFFF]){1,4000}${END}`,
});
const orNull = <T extends ReturnType<typeof Type.Integer> | typeof text>(schema: T) =>
  Type.Union([schema, Type.Null()]);
const page = Type.Integer({ minimum: 1, maximum: 100000 });
const paragraph = orNull(Type.Integer({ minimum: 1, maximum: 10000 }));
const textStart = orNull(Type.Integer({ minimum: 0, maximum: 9999999 }));
const textEnd = orNull(Type.Integer({ minimum: 1, maximum: 10000000 }));
const note = orNull(text);

export const SourceAnnotation = closed({
  id: AnnotationId,
  page,
  paragraph,
  textStart,
  textEnd,
  quote: text,
  note,
});
export const SourceAnnotations = closed({
  annotations: Type.Array(SourceAnnotation, { maxItems: 500 }),
});

const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)${END}`,
});
const params = closed({ id: WorkId, sourceId: AnnotationId });
const base = {
  path: "/api/v1/works/{id}/sources/{sourceId}/annotations",
  inventory: "app/api/works/[id]/sources/[sourceId]/annotations/route.ts",
  access: "student_enrolled",
} as const;
const readErrors = [
  error(401, "unauthorized"),
  error(404, "not_found"),
  error(503, "unavailable"),
] as const;
const invalidInput = error(422, "invalid_input");
const writeErrors = [
  ...MUTATION_GUARD,
  ...readErrors,
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  invalidInput,
] as const;
const json = { params, contentType: "application/json", maxBodyBytes: 65536 } as const;

export const sourceAnnotationRoutes = [
  defineRoute({
    ...base,
    id: "work.source-annotations.get",
    method: "GET",
    summary:
      "Lists the student's private annotations on the PDF of one source of the work, in page order.",
    request: { params },
    responses: [{ status: 200, description: "annotations in page order", body: SourceAnnotations }],
    errors: readErrors,
  }),
  defineRoute({
    ...base,
    id: "work.source-annotations.post",
    method: "POST",
    summary:
      "Marks a passage of the PDF: page and marked text, optionally the paragraph, the text-layer range (both ends) and a note. A source holds up to 500 annotations.",
    request: {
      ...json,
      body: closed({
        page,
        quote: text,
        paragraph: Type.Optional(paragraph),
        textStart: Type.Optional(textStart),
        textEnd: Type.Optional(textEnd),
        note: Type.Optional(note),
      }),
    },
    responses: [{ status: 201, description: "created annotation", body: SourceAnnotation }],
    errors: writeErrors,
  }),
  defineRoute({
    ...base,
    id: "work.source-annotations.patch",
    method: "PATCH",
    summary:
      "Updates supplied fields. Null clears the paragraph, the note or the whole range; page and marked text stay set.",
    request: {
      ...json,
      body: closed({
        annotationId: AnnotationId,
        page: Type.Optional(page),
        quote: Type.Optional(text),
        paragraph: Type.Optional(paragraph),
        textStart: Type.Optional(textStart),
        textEnd: Type.Optional(textEnd),
        note: Type.Optional(note),
      }),
    },
    responses: [{ status: 200, description: "updated annotation", body: SourceAnnotation }],
    errors: writeErrors,
  }),
  defineRoute({
    ...base,
    id: "work.source-annotations.delete",
    method: "DELETE",
    summary: "Deletes the annotation selected by the annotationId query parameter.",
    request: { params, query: closed({ annotationId: AnnotationId }) },
    responses: [{ status: 204, description: "removed" }],
    errors: [...MUTATION_GUARD, ...readErrors, invalidInput],
  }),
] as const;
