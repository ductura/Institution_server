import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// AI-RAZINE-FAKULTET-RUTE-SRV (Daniel 18 Dec 2026: the faculty defines its own
// AI levels; docs/contracts/ai-levels-v1.md): the HTTP layer over
// 20261226100000 (institution.ai_level, app.ai_levels, app.ai_level_create,
// app.ai_level_rename, app.ai_level_retire). A level is a named mapping onto an
// AI policy and, optionally, a subset of the purpose catalogue (version 2); the
// mapping never changes, only the names and descriptions, and a level is only
// retired. The three flags only describe the level. Until an administrator
// writes, the institution has the default template of the three policies.
// D-175 stands: the levels are what a course chooses from, never a cap.

const AiPolicy = Type.Union([
  Type.Literal("prohibited"),
  Type.Literal("partially_allowed"),
  Type.Literal("encouraged"),
]);
/** The purpose catalogue, version 2 (server/domain/assistant/purpose-catalog.ts). */
const AiPurpose = Type.Union(
  [
    "formatting",
    "proofreading",
    "literature_search",
    "transcription",
    "translation",
    "explanation",
    "brainstorming",
    "restructuring",
    "example_generation",
    "data_coding",
  ].map((key) => Type.Literal(key)),
);
const LevelKey = Type.String({ pattern: "^[a-z][a-z0-9_-]{0,39}$", maxLength: 40 });
// NUL and a lone surrogate are 422 too, where every JSON body is read
// (server/http/storable-body.ts): a pattern added here would be a breaking change of a published schema.
const Name = Type.String({ minLength: 1, maxLength: 80 });
const Description = Type.String({ minLength: 1, maxLength: 1000 });
const Names = {
  nameHr: Name,
  nameEn: Name,
  descriptionHr: Description,
  descriptionEn: Description,
};

const Level = closed({
  key: LevelKey,
  ...Names,
  aiPolicy: AiPolicy,
  aiPurposes: Type.Union([Type.Array(AiPurpose, { maxItems: 10, uniqueItems: true }), Type.Null()]),
  purposeCatalogVersion: Type.Literal(2),
  lektaAllowed: Type.Boolean(),
  aiTextWithDeclaration: Type.Boolean(),
  declarationRequired: Type.Boolean(),
  template: Type.Boolean(),
  retiredAt: Type.Union([
    Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" }),
    Type.Null(),
  ]),
});

const WRITE_ERRORS = [
  ...MUTATION_GUARD,
  error(401, "unauthorized"),
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  error(403, "forbidden"),
  error(422, "invalid_input"),
  error(503, "unavailable"),
];
const KeyParam = closed({ key: LevelKey });

export const aiLevelsGet = defineRoute({
  id: "institution.ai-levels.get",
  method: "GET",
  path: "/api/v1/institution/ai-levels",
  inventory: "app/api/institution/ai-levels/route.ts",
  access: "signed_in",
  summary:
    "The AI levels of the caller's institution, for a confirmed teacher or administrator of it whose role is in force, in their order. Until an administrator writes, these are the default template of the three AI policies (template true). A retired level is still listed, with retiredAt; a course may not choose it. aiPurposes null: the level does not narrow the purposes, the assignment does. The three flags only describe the level and enforce nothing. No query: any query parameter is 422. A student and an account without such a role are 403.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the levels",
      body: closed({ levels: Type.Array(Level, { minItems: 1, maxItems: 32 }) }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const aiLevelsPost = defineRoute({
  id: "institution.ai-levels.post",
  method: "POST",
  path: "/api/v1/institution/ai-levels",
  inventory: "app/api/institution/ai-levels/route.ts",
  access: "institution_admin",
  summary:
    "An administrator of the institution adds an AI level: exactly {key, nameHr, nameEn, descriptionHr, descriptionEn, aiPolicy, aiPurposes, lektaAllowed, aiTextWithDeclaration, declarationRequired}, at most 8 KiB, sent as application/json. The first write of an institution stores the default template first. created is false when the same level is already stored under the key. Another level under a used or retired key, or a 33rd level, is 409. prohibited takes no purpose and no AI text; any other policy that names purposes names at least one. A name of 80 characters at most, a description of 1 to 1000 with line breaks, and nothing invisible; otherwise 422. A teacher, a student and an account without a confirmed administrator role are 403. The mapping is fixed from then on. The change is recorded in the trail in the same transaction. Success follows the database commit.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 8192,
    body: closed({
      key: LevelKey,
      ...Names,
      aiPolicy: AiPolicy,
      // A purpose named twice is 422 from the database (no uniqueItems in a request schema).
      aiPurposes: Type.Union([Type.Array(AiPurpose, { maxItems: 10 }), Type.Null()]),
      lektaAllowed: Type.Boolean(),
      aiTextWithDeclaration: Type.Boolean(),
      declarationRequired: Type.Boolean(),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the level is stored",
      body: closed({ created: Type.Boolean() }),
      headers: ["cache-control"],
    },
  ],
  errors: [...WRITE_ERRORS, error(409, "conflict")],
});

export const aiLevelPut = defineRoute({
  id: "institution.ai-level.put",
  method: "PUT",
  path: "/api/v1/institution/ai-levels/{key}",
  inventory: "app/api/institution/ai-levels/[key]/route.ts",
  access: "institution_admin",
  summary:
    "An administrator of the institution changes the names and descriptions of one AI level: exactly {nameHr, nameEn, descriptionHr, descriptionEn}, at most 8 KiB, sent as application/json. The mapping (policy, purposes and flags) never changes. changed is false when the level already held exactly these. A level the institution does not have is 404. A malformed key or body is 422. A teacher, a student and an account without a confirmed administrator role are 403. The change is recorded in the trail in the same transaction.",
  request: {
    params: KeyParam,
    contentType: "application/json",
    maxBodyBytes: 8192,
    body: closed(Names),
  },
  responses: [
    {
      status: 200,
      description: "the names are stored",
      body: closed({ changed: Type.Boolean() }),
      headers: ["cache-control"],
    },
  ],
  errors: [...WRITE_ERRORS, error(404, "not_found")],
});

export const aiLevelRetirePost = defineRoute({
  id: "institution.ai-level-retire.post",
  method: "POST",
  path: "/api/v1/institution/ai-levels/{key}/retire",
  inventory: "app/api/institution/ai-levels/[key]/retire/route.ts",
  access: "institution_admin",
  summary:
    "An administrator of the institution retires one AI level: no body. A retired level stays listed and never returns; no course may choose it from then on. changed is false when it was already retired. The last level in use is never retired: 409. A level the institution does not have is 404, a malformed key 422. A teacher, a student and an account without a confirmed administrator role are 403. The change is recorded in the trail in the same transaction.",
  request: { params: KeyParam },
  responses: [
    {
      status: 200,
      description: "the level is retired",
      body: closed({ changed: Type.Boolean() }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const aiLevelRoutes = [aiLevelsGet, aiLevelsPost, aiLevelPut, aiLevelRetirePost] as const;
