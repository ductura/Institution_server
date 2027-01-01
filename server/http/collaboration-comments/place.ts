// SRV-ED-KOM-VISE-MJESTA (Ductus#2063, ED-CIJELI D56): the HTTP edge of
// POST /api/v1/comment-places (collaboration.comment-place.post). The teacher
// of the work adds a further place (a text anchor) to a thread a teacher
// opened. The edge is thread-write.ts; in its one transaction run the RPC of
// migration 20261221520000 and the check of the anchor against the current
// text of the work (checkAnchor, as for a new thread). The database decides the relation first (the student owner 403,
// anybody else, another work and a missing thread 404) and the state (409), so
// only the teacher of the work learns whether a quote is in the text. A
// refused anchor throws, so the place is rolled back. A log line carries the
// route and one closed code, never the anchor or the ids.
import type { ActorTransaction, WithActor } from "../../database/index.ts";

import type { Route } from "../index.ts";

import { checkAnchor, type Anchor } from "./store.ts";
import { createThreadWriteRoute } from "./thread-write.ts";

export const ADD_PLACE = "SELECT collaboration.add_comment_thread_place($1, $2, $3::jsonb)";
/** The answer of checkAnchor as the refusal of the database it stands for. */
const ANCHOR_REFUSALS: Readonly<Record<409 | 422 | 503, string>> = {
  409: "ZD409",
  422: "ZD422",
  503: "anchor_unavailable",
};

type PlaceInput = { anchor: Anchor; documentId: string; threadId: string };

async function addPlace(tx: ActorTransaction, input: PlaceInput): Promise<void> {
  await tx.query(ADD_PLACE, [input.documentId, input.threadId, JSON.stringify(input.anchor)]);
  const status = await checkAnchor(tx, input.documentId, input.anchor);
  if (status !== 200) {
    throw Object.assign(new Error("anchor refused"), { code: ANCHOR_REFUSALS[status] });
  }
}

export const createCommentPlaceRouteFor = (main: { withActor: WithActor }): Route =>
  createThreadWriteRoute<PlaceInput>("collaboration.comment-place.post", main, addPlace);
