import { Value } from "@sinclair/typebox/value";

import {
  isClip,
  studioExchangeGet,
  studioExchangePost,
  workIdFromPath,
} from "../../contracts/index.ts";
import { createStudioExchange, type ExchangeLane, type WithActor } from "../../database/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";
import {
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const BODY_TIMEOUT_MS = 5_000;
const EMPTY_ALLOWED = new Set([
  "note",
  "feedback",
  "second",
  "proposal",
  "objection",
  "final",
  "proposedBy",
]);

// The route schemas close every object and bound each string. Also check
// semantic blanks, unpaired surrogates and control characters PostgreSQL
// cannot store, including JSON-escaped NUL. Permit tabs and line breaks.
function validFields(entry: object): boolean {
  for (const [field, value] of Object.entries(entry)) {
    if (typeof value !== "string") continue;
    if (field === "audio") {
      if (!isClip(value)) return false;
      continue;
    }
    if (value === "" && EMPTY_ALLOWED.has(field)) continue;
    if (!value.trim() || /[\p{Cs}\p{Cc}]/u.test(value.replace(/[\t\n\r]/gu, ""))) return false;
  }
  return true;
}

type Feed = { items: { lane: string; history?: object[] }[]; candidates: object[] };

// A valid item on a different lane, or teacher identities in a student
// feed, must never pass the generic success schema on their own.
function visibleFeed(body: Feed, lane: ExchangeLane): boolean {
  return (
    (lane === "mentors" || body.candidates.length === 0) &&
    body.candidates.every(validFields) &&
    body.items.length <= (lane === "audio" ? 5 : 100) &&
    body.items.every(
      (item) =>
        item.lane === lane && validFields(item) && (item.history?.every(validFields) ?? true),
    )
  );
}

export function createStudioExchangeRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  const store = createStudioExchange(withActor);
  return [studioExchangeGet, studioExchangePost].map((contract) => ({
    contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const documentId = workIdFromPath(params?.documentId ?? "");
      const lane = params?.lane;
      if (
        documentId === null ||
        (lane !== "audio" && lane !== "portfolio" && lane !== "private" && lane !== "mentors")
      ) {
        return refuse(response, 404, "not_found");
      }

      let command: object | undefined;
      if (contract.method === "POST") {
        const types = request.headersDistinct["content-type"];
        if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
          return refuse(response, 415, "unsupported_media_type");
        }
        const raw = await readBodyWithLimit(
          request,
          contract.request.maxBodyBytes!,
          BODY_TIMEOUT_MS,
        );
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        if (
          !Value.Check(contract.request.body!, json.value) ||
          json.value.lane !== lane ||
          !validFields(json.value)
        ) {
          return sendProblem(response, 422, "invalid_input");
        }
        command = json.value;
      }

      const result = command
        ? await store.write(token, documentId, lane, command)
        : await store.get(token, documentId, lane);
      if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
      if (result.status === "not_found") return sendProblem(response, 404, "not_found");
      if (command && result.status === "conflict") return sendProblem(response, 409, "conflict");
      if (command && result.status === "invalid")
        return sendProblem(response, 422, "invalid_input");

      const success = contract.responses.find((spec) => spec.status === 200)!;
      if (
        result.status !== "ok" ||
        !Value.Check(success.body!, result.body) ||
        (!command && !visibleFeed(result.body as Feed, lane))
      ) {
        reportServerError(
          "route",
          new Error("Studio exchange unavailable"),
          requestIdOf(response),
          contract.id,
        );
        return sendProblem(response, 503, "unavailable");
      }
      sendJson(response, 200, result.body);
      if (command) void recordActivity(token, withActor).catch(() => undefined);
    },
  }));
}
