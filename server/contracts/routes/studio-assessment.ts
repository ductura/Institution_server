import { Type } from "@sinclair/typebox";
import { closed, defineRoute, error } from "../schema/index.ts";
import { Id, WorkId } from "./comments.ts";
import { RequestKeyWithConflict } from "./request-key.ts";
import { MUTATION_GUARD } from "./shared.ts";

// STUDIO-09-SRV (Ductura Studio 60, functions 23, 37 and 38): a sealed
// comparison between the author and one teacher of a work. The database
// returns the other answer only after the caller has committed its own.
const kind = Type.Union([
  Type.Literal("rubric"),
  Type.Literal("method"),
  Type.Literal("understanding"),
]);
const level = Type.Union([Type.Literal("revisit"), Type.Literal("partial"), Type.Literal("met")]);
const text = Type.String({ minLength: 1, maxLength: 2000 });
const answer = closed({ level: Type.Union([level, Type.Null()]), note: text });
const feed = closed({
  items: Type.Array(
    closed({
      id: Id,
      kind,
      nodeId: WorkId,
      topic: text,
      own: Type.Union([answer, Type.Null()]),
      other: Type.Union([answer, Type.Null()]),
      otherAnswered: Type.Boolean(),
    }),
    { maxItems: 100 },
  ),
});
const command = Type.Union([
  closed({
    op: Type.Literal("open"),
    kind,
    nodeId: WorkId,
    topic: text,
    requestKey: RequestKeyWithConflict,
  }),
  closed({ op: Type.Literal("answer"), id: Id, level: Type.Optional(level), note: text }),
  closed({ op: Type.Literal("withdraw"), id: Id }),
]);
const params = closed({ documentId: WorkId });
const work = {
  path: "/api/v1/works/{documentId}/studio-assessments",
  inventory: "app/api/works/[documentId]/studio-assessments/route.ts",
  access: "owner_or_course_teacher",
} as const;

export const studioAssessmentsGet = defineRoute({
  id: "work.studio-assessments.get",
  method: "GET",
  ...work,
  summary:
    "Lists the sealed assessment rounds of a work between its author and the calling teacher, or, for the author, with every teacher. The other side's answer is returned only after the caller has committed its own; until then only whether it exists.",
  request: { params },
  responses: [{ status: 200, description: "the rounds visible to the caller", body: feed }],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});
export const studioAssessmentsPost = defineRoute({
  id: "work.studio-assessments.post",
  method: "POST",
  ...work,
  summary:
    "A teacher opens a round on a criterion, the method or one passage, or withdraws it before the author answers. Either side commits its answer once; a committed answer never changes. A criterion and a method take a level, understanding takes none.",
  request: { params, contentType: "application/json", maxBodyBytes: 16384, body: command },
  responses: [
    {
      status: 200,
      description: "the change was applied",
      body: closed({ saved: Type.Literal(true) }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});
export const studioAssessmentRoutes = [studioAssessmentsGet, studioAssessmentsPost] as const;
