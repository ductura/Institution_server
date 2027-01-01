// The edge of a write on one comment thread of a work, in the order of the
// comments edge: the session cookie (401), the media type, the bounded body,
// the shape of the contract, then one transaction on the work the body names.
// The database decides the relation and the state; an error thrown by the
// write rolls it back. A log line carries the route and one closed code, never
// the body or the ids. Used by comment-places and comment-criteria.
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

const BODY_TIMEOUT_MS = 5_000;
const DB_REFUSALS = new Map<string, readonly [number, string]>([
  ["ZD401", [401, "unauthorized"]],
  ["ZD403", [403, "forbidden"]],
  ["ZD404", [404, "not_found"]],
  ["ZD409", [409, "conflict"]],
  ["ZD422", [422, "invalid_input"]],
]);

/** The route `id` that answers 204 once `write` ran; the contract of `id` checks the body as `Input`. */
export function createThreadWriteRoute<Input extends { documentId: string }>(
  id: string,
  main: { withActor: WithActor },
  write: (tx: ActorTransaction, input: Input) => Promise<unknown>,
): Route {
  const contract = ROUTES.find((route) => route.id === id)!;
  return {
    contract,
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
      const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes!, BODY_TIMEOUT_MS);
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(contract.request.body!, json.value))
        return sendProblem(response, 422, "invalid_input");
      const input = json.value as Input;
      try {
        await withWork(main.withActor, token, input.documentId, (tx, { id }) =>
          write(tx, { ...input, documentId: id }),
        );
        response.writeHead(204, { "cache-control": "no-store" });
        return void response.end();
      } catch (error) {
        const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
        const refusal = typeof code === "string" ? DB_REFUSALS.get(code) : undefined;
        if (refusal !== undefined) return sendProblem(response, ...refusal);
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}
