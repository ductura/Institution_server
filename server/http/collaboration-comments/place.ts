// SRV-ED-KOM-VISE-MJESTA (Ductus#2063, ED-CIJELI D56): the HTTP edge of
// POST /api/v1/comment-places (collaboration.comment-place.post). The teacher
// of the work adds a further place (a text anchor) to a thread a teacher
// opened. The edge only, in the order of the comments edge: the session
// cookie (401), the media type, the bounded body, the shape of the contract,
// then, in one transaction, the RPC of migration 20261221520000 and the check
// of the anchor against the current text of the work (checkAnchor, as for a
// new thread). The database decides the relation first (the student owner 403,
// anybody else, another work and a missing thread 404) and the state (409), so
// only the teacher of the work learns whether a quote is in the text. A
// refused anchor throws, so the place is rolled back. A log line carries the
// route and one closed code, never the anchor or the ids.
import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import { withWork, type ActorTransaction, type WithActor } from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendProblem,
  type Route,
} from "../index.ts";

import { checkAnchor, type Anchor } from "./store.ts";

const CONTRACT = ROUTES.find((route) => route.id === "collaboration.comment-place.post")!;
const BODY = CONTRACT.request.body!;
const BODY_TIMEOUT_MS = 5_000;
export const ADD_PLACE = "SELECT collaboration.add_comment_thread_place($1, $2, $3::jsonb)";
const DB_REFUSALS = new Map<string, readonly [number, string]>([
  ["ZD401", [401, "unauthorized"]],
  ["ZD403", [403, "forbidden"]],
  ["ZD404", [404, "not_found"]],
  ["ZD409", [409, "conflict"]],
  ["ZD422", [422, "invalid_input"]],
]);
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

export function createCommentPlaceRouteFor(main: { withActor: WithActor }): Route {
  return {
    contract: CONTRACT,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const types = request.headersDistinct["content-type"];
      if (
        types?.length !== 1 ||
        types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
      ) {
        return refuse(response, 415, "unsupported_media_type");
      }
      const raw = await readBodyWithLimit(request, CONTRACT.request.maxBodyBytes!, BODY_TIMEOUT_MS);
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(BODY, json.value)) return sendProblem(response, 422, "invalid_input");
      const input = json.value as PlaceInput;
      try {
        await withWork(main.withActor, token, input.documentId, (tx, { id }) =>
          addPlace(tx, { ...input, documentId: id }),
        );
        response.writeHead(204, { "cache-control": "no-store" });
        return void response.end();
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
        const refusal = typeof code === "string" ? DB_REFUSALS.get(code) : undefined;
        if (refusal !== undefined) return sendProblem(response, ...refusal);
        reportServerError("route", error, requestIdOf(response), CONTRACT.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}
