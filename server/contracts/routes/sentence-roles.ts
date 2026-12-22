import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { WorkId } from "./collaboration.ts";
import { END } from "./teacher.ts";

// RAZ-4-ULOGE-UGOVOR-SRV (Ductus#2077 c.7926643672; contract
// docs/contracts/sentence-roles-v1.md): the role each sentence of a submitted
// work has in its argument, for the teacher of the work. An unreliable reading
// aid: no text, no count, no share, no probability and nothing about
// authorship, a grade or a decision (PRODUCT §5), and no field here can carry
// one. A model answers only after it passed its release measurement; until
// then every submitted work is 409 model_not_released. No handler yet: the
// route is in CONTRACT_ONLY until RAZ-4-ULOGE-SRV mounts it.

/** The codes of a role on the wire, in the order of the labels of the model. */
export const SENTENCE_ROLES = [
  "thesis",
  "definition",
  "method",
  "result",
  "claim_with_source",
  "claim_without_source",
  "limitation",
  "conclusion",
  "other",
] as const;

const Index = (minimum: number) => Type.Integer({ minimum, maximum: Number.MAX_SAFE_INTEGER });

export const sentenceRolesGet = defineRoute({
  id: "work.sentence-roles.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/sentence-roles",
  inventory: "app/api/works/[documentId]/sentence-roles/route.ts",
  access: "course_teacher",
  summary:
    "The role of each sentence of a submitted work for a teacher or mentor of the work: thesis, definition, method, result, claim_with_source, claim_without_source, limitation, conclusion or other. revision is the submitted revision that was read and modelVersion the model that answered. sentences are in document order: block is the index of the text block from 0, start and end count code points of the block, end is not included and is after start; a sentence of a heading is always other, and a work without a sentence gives an empty list. An unreliable reading aid: no text, count, share or probability, nothing about authorship, no grade and no decision. A work without a live submission is 409 work_not_submitted; a submitted work while no model is released is 409 model_not_released. The student of the work, another teacher's work and an unknown or malformed id are the same 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the role of each sentence of the submitted revision",
      body: closed({
        /** The submitted revision whose sentences these are. */
        revision: Index(0),
        /** The version of the model that gave the roles, e.g. raz-uloge-v1. */
        modelVersion: Type.String({ pattern: `^[a-z0-9][a-z0-9.-]{0,63}${END}` }),
        sentences: Type.Array(
          closed({
            block: Index(0),
            start: Index(0),
            end: Index(1),
            role: Type.Union(SENTENCE_ROLES.map((role) => Type.Literal(role))),
          }),
        ),
      }),
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(409, "work_not_submitted"),
    error(409, "model_not_released"),
    error(503, "unavailable"),
  ],
});

export const sentenceRolesRoutes = [sentenceRolesGet] as const;
