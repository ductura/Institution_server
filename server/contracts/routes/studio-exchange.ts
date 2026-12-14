import { Type } from "@sinclair/typebox";
import { closed, defineRoute, error } from "../schema/index.ts";
import { Id, WorkId } from "./comments.ts";
import { MUTATION_GUARD } from "./shared.ts";

const lane = Type.Union([
  Type.Literal("audio"),
  Type.Literal("portfolio"),
  Type.Literal("mentors"),
]);
const params = closed({ documentId: WorkId, lane });
const text = Type.String({ minLength: 1, maxLength: 1800 });
const optionalText = Type.String({ maxLength: 1800 });
const label = Type.String({ minLength: 1, maxLength: 120 });
const version = {
  id: Id,
  revision: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
};
const passage = { nodeId: WorkId, quote: text };
const audio = {
  lane: Type.Literal("audio"),
  ...passage,
  note: optionalText,
  audio: Type.String({ minLength: 18, maxLength: 413360 }),
};
const portfolio = { lane: Type.Literal("portfolio"), period: label, skill: label, text };
const mentors = { lane: Type.Literal("mentors"), ...passage, topic: text, lead: text };
const side = Type.Union([Type.Literal("lead"), Type.Literal("second")]);
const feed = closed({
  candidates: Type.Array(closed({ id: Id, name: text })),
  items: Type.Array(
    Type.Union([
      closed({ ...version, ...audio, own: Type.Boolean() }),
      closed({ ...version, ...portfolio, feedback: optionalText }),
      closed({
        ...version,
        ...mentors,
        second: optionalText,
        proposal: optionalText,
        objection: optionalText,
        final: optionalText,
        side,
        otherName: text,
        proposedBy: Type.Union([Type.Literal(""), Type.Literal("lead"), Type.Literal("second")]),
      }),
    ]),
    { maxItems: 100 },
  ),
});
const command = Type.Union([
  closed({ ...audio, op: Type.Literal("create") }),
  closed({ ...portfolio, op: Type.Literal("create") }),
  closed({ ...mentors, op: Type.Literal("create"), otherId: Id }),
  closed({
    ...version,
    lane: Type.Union([Type.Literal("audio"), Type.Literal("portfolio")]),
    op: Type.Literal("revoke"),
  }),
  closed({ ...version, lane: Type.Literal("portfolio"), op: Type.Literal("feedback"), text }),
  closed({
    ...version,
    lane: Type.Literal("mentors"),
    op: Type.Union([Type.Literal("second"), Type.Literal("propose"), Type.Literal("return")]),
    text,
  }),
  closed({ ...version, lane: Type.Literal("mentors"), op: Type.Literal("approve") }),
]);
const work = {
  path: "/api/v1/works/{documentId}/studio-exchange/{lane}",
  inventory: "app/api/works/[documentId]/studio-exchange/[lane]/route.ts",
  access: "owner_or_course_teacher",
} as const;

export const studioExchangeGet = defineRoute({
  id: "work.studio-exchange.get",
  method: "GET",
  ...work,
  summary:
    "Lists only explicitly shared recordings or reflections visible to this work participant, or discussions between the two authorised teachers. Candidates are returned only to an eligible teacher in the mentors lane.",
  request: { params },
  responses: [{ status: 200, description: "entries visible in one lane of the work", body: feed }],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});
export const studioExchangePost = defineRoute({
  id: "work.studio-exchange.post",
  method: "POST",
  ...work,
  summary:
    "Shares or withdraws a recording or portfolio entry, or advances a two-teacher discussion. The lane must match the path. Updates compare the visible revision. Confirmation requires the other teacher and does not publish to the student.",
  request: { params, contentType: "application/json", maxBodyBytes: 524288, body: command },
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
export const studioExchangeRoutes = [studioExchangeGet, studioExchangePost] as const;
