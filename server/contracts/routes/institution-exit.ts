import { Type } from "@sinclair/typebox";

import {
  INSTITUTION_EXIT_STATES_V1,
  MAX_WRITTEN_REQUEST_REF_LENGTH,
} from "../institution-exit/index.ts";
import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// PRAVO-IZVOZ-USTANOVA, plan M10.6-P02 (F-04, D-274 MQ12; owner decision
// Ductus#2071 c.7641121757): the operator's routes of an institution's exit.
// The operator records the institution's written request, then starts the
// export job, which writes the package ductura-institution-exit-v1 (contract
// server/contracts/institution-exit, docs/adr/institution-exit.md) to the
// server's private exit directory and ends ready with the SHA-256 of the
// manifest, or failed with a closed code. The export only reads; it deletes
// nothing. Handing the package over (P03) is not here. Only /api/v1/ops:
// no administrator, teacher or student has a route (INSTITUTION_EXIT_NEVER_V1
// "start-from-user-route"). Institutions and accounts are named only by
// internal ids, the request only by its registry number.

/** The most exits one answer of the operator's list carries. */
export const INSTITUTION_EXITS_PAGE = 100;

/** Why a run failed; the list is closed. */
export const INSTITUTION_EXIT_FAILURES = [
  "read_failed",
  "storage_failed",
  "manifest_invalid",
] as const;

const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));

/** Date.toISOString of a finite instant. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** One line of visible text: no control, bidi or line-break character, not blank. */
const Label = (maxLength: number) =>
  Type.String({
    minLength: 1,
    maxLength,
    pattern:
      "^(?=.*[^\\u0020\\u00A0\\u2000-\\u200D\\u202F\\u205F\\u3000\\uFEFF])[^\\u0000-\\u001F\\u007F-\\u009F\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]+$",
  });

export const InstitutionExit = closed({
  exitId: Uuid,
  institutionId: Uuid,
  /** The registry number of the institution's letter, never its text. */
  writtenRequestRef: Label(MAX_WRITTEN_REQUEST_REF_LENGTH),
  /** A label of the named recipient, never an address or an account. */
  recipientLabel: Label(120),
  state: literals(INSTITUTION_EXIT_STATES_V1),
  /** The internal id of the operator's account that recorded the request. */
  requestedBy: Uuid,
  requestedAt: Instant,
  startedAt: Type.Union([Instant, Type.Null()]),
  finishedAt: Type.Union([Instant, Type.Null()]),
  /** SHA-256 of manifest.json of a ready package; null in every other state. */
  manifestSha256: Type.Union([Type.String({ pattern: "^[0-9a-f]{64}$" }), Type.Null()]),
  failureCode: Type.Union([literals(INSTITUTION_EXIT_FAILURES), Type.Null()]),
});

const OPERATOR_DOOR =
  "The pipeline decides who reaches it, before the route: 403 forbidden from a network outside the list (step 3), or for an account not on the operator list of the server or without a confirmed second factor (step 8); 401 unauthenticated without a live session. The database refuses any account without an operator row in force (403).";

export const opsInstitutionExitsGet = defineRoute({
  id: "ops.institution-exits.get",
  method: "GET",
  path: "/api/v1/ops/institution-exits",
  inventory: "app/api/ops/institution-exits/route.ts",
  access: "operator",
  summary: `The operator's list of institution exits (M10.6-P02), newest first, at most 100 (truncated says more exist): each with the institution, the registry number of its written request, the recipient label, the state and, when ready, the SHA-256 of the package's manifest. An exit never deletes anything. ${OPERATOR_DOOR}`,
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the exits, possibly none",
      body: closed({
        exits: Type.Array(InstitutionExit, { maxItems: INSTITUTION_EXITS_PAGE }),
        truncated: Type.Boolean(),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthenticated"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const opsInstitutionExitsPost = defineRoute({
  id: "ops.institution-exits.post",
  method: "POST",
  path: "/api/v1/ops/institution-exits",
  inventory: "app/api/ops/institution-exits/route.ts",
  access: "operator",
  summary: `The operator records an institution's written request to leave (M10.6-P02, D-274 MQ12). The body is exactly {"institutionId", "writtenRequestRef", "recipientLabel"}: the registry number of the letter (at most 120 characters, never its text) and a label of the named recipient (at most 120, never an address or an account), each one line of visible text; at most 512 bytes of application/json, anything else is 422. An unknown institution is 404; a second open exit (requested or running) of the same institution is 409. The new exit is requested; nothing is read yet. ${OPERATOR_DOOR}`,
  request: {
    contentType: "application/json",
    maxBodyBytes: 512,
    body: closed({
      institutionId: Uuid,
      writtenRequestRef: Label(MAX_WRITTEN_REQUEST_REF_LENGTH),
      recipientLabel: Label(120),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the requested exit",
      body: closed({ exit: InstitutionExit }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthenticated"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const opsInstitutionExitRunsPost = defineRoute({
  id: "ops.institution-exit-runs.post",
  method: "POST",
  path: "/api/v1/ops/institution-exits/runs",
  inventory: "app/api/ops/institution-exits/runs/route.ts",
  access: "operator",
  summary: `The operator starts the export of an exit (M10.6-P02). The body is exactly {"exitId"}, at most 128 bytes of application/json; anything else is 422. A requested or failed exit, or one running for more than 6 hours (a run left behind), becomes running and the answer is 202 at once; the job then reads every source of the institution's data through the one operator reader of the database and writes the package ductura-institution-exit-v1 (manifest.json and one data/class-NN.jsonl per data class 1 to 30) to the server's private exit directory, and the exit ends ready with the SHA-256 of the manifest or failed with read_failed, storage_failed or manifest_invalid (read it with GET). Only the run of this start can finish the exit; a run that finds a whole package an earlier run of the same exit wrote and could not record finishes with that package instead of reading again. The export only reads: nothing is deleted, no retention or legal hold changes. An unknown exit is 404, one in another state 409; without a configured exit directory nothing starts (503). ${OPERATOR_DOOR}`,
  request: {
    contentType: "application/json",
    maxBodyBytes: 128,
    body: closed({ exitId: Uuid }),
  },
  responses: [
    {
      status: 202,
      description: "the exit runs; the job writes the package after the answer",
      body: closed({ exit: InstitutionExit }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthenticated"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const institutionExitRoutes = [
  opsInstitutionExitsGet,
  opsInstitutionExitsPost,
  opsInstitutionExitRunsPost,
] as const;
