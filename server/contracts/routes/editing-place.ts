import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { WorkId } from "./versions.ts";

// ED-POB-10.a (docs/contracts/editing-place-v1.md): where the person last edited
// the work, for going on at the same place on another device. Only the place is
// kept, never the text, and everyone reads only an own one.

const Place = closed({
  block: Type.String({ pattern: "^[a-zA-Z0-9_-]{1,64}(?![\\s\\S])" }),
  /** UTF-16 units from the start of the block. */
  offset: Type.Integer({ minimum: 0, maximum: 1_000_000 }),
});
/** Date.toISOString of a finite instant. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const Kept = closed({
  place: Type.Union([Place, Type.Null()]),
  savedAt: Type.Union([Instant, Type.Null()]),
});
const path = "/api/v1/works/{documentId}/editing-place";
const inventory = "app/api/works/[documentId]/editing-place/route.ts";

export const workEditingPlaceGet = defineRoute({
  id: "work.editing-place.get",
  method: "GET",
  path,
  inventory,
  access: "student_owner",
  summary:
    "Where the signed-in student last edited the work: the block, the offset in it and when it was kept; both null when nothing is kept. In a team's shared document each current member reads only an own place. The block may be gone from the work since; the client then ignores the place. A teacher, a mentor, everyone else, an unknown and a malformed work get one 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [{ status: 200, description: "the caller's own place, or nulls", body: Kept }],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const workEditingPlacePut = defineRoute({
  id: "work.editing-place.put",
  method: "PUT",
  path,
  inventory,
  access: "student_owner",
  summary:
    "Keeps where the signed-in student last edited the work, or forgets it with {place: null}; the last write stays. The server does not check that the block is in the work. Answers the place as it is kept now. The work, its evidence and its submission are unchanged. In a team's shared document each current member writes only an own place. Everyone else, an unknown and a malformed work get one 404.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 1_024,
    body: closed({ place: Type.Union([Place, Type.Null()]) }),
  },
  responses: [{ status: 200, description: "the place as it is kept now", body: Kept }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const editingPlaceRoutes = [workEditingPlaceGet, workEditingPlacePut] as const;
