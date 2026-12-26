import { Value } from "@sinclair/typebox/value";
import type { IncomingMessage, ServerResponse } from "node:http";

import { isWorkId, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import { createRevisionPoint, type RevisionPoint, type WithActor } from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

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

// The name of a saved point over HTTP (SRV-ED-VERZIJA-TOCKA, B74 "Spremi točku"):
//   POST /api/v1/works/{documentId}/checkpoints  {name, requestKey?} or {name, expectedRevision}
// The session decides who asks; app.record_revision_point decides whether the
// caller owns the work and which revision the name is kept against (the one
// the work is at). Another's, an unknown and a malformed work read the same
// 404 (C-23). The body cannot select a past revision, and the answer is checked against
// its contract before it leaves.
const found = ROUTES.find((route) => route.id === "work.checkpoints.post");
const ANSWER = found?.responses.find((response) => response.status === 200)?.body;
if (found === undefined || ANSWER === undefined)
  throw new Error("no contract work.checkpoints.post");
const ROUTE = found;
const SCHEMA = ANSWER;

const BODY_TIMEOUT_MS = 5_000;

type Body = { name: string; requestKey?: string; expectedRevision?: number };

/** The JSON body exactly as the contract says, or a refusal already sent. */
async function bodyOf(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<{ ok: true; value: Body } | { ok: false }> {
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    refuse(response, 415, "unsupported_media_type");
    return { ok: false };
  }
  const raw = await readBodyWithLimit(request, ROUTE.request.maxBodyBytes!, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return { ok: false };
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return { ok: false };
  }
  if (!Value.Check(ROUTE.request.body!, json.value)) {
    sendProblem(response, 422, "invalid_input");
    return { ok: false };
  }
  return { ok: true, value: json.value as Body };
}

export function createRevisionPointRoute(record: RevisionPoint): Route {
  return {
    contract: ROUTE,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const parsed = await bodyOf(request, response);
      if (!parsed.ok) return;
      const id = workIdFromPath(params?.documentId ?? "");
      if (id === null || !isWorkId(id)) return sendProblem(response, 404, "not_found");
      const { name, requestKey, expectedRevision } = parsed.value;
      if (requestKey !== undefined && expectedRevision !== undefined)
        return sendProblem(response, 422, "invalid_input");
      const result =
        expectedRevision === undefined
          ? await record(token, id, name, requestKey?.toLowerCase())
          : await record(token, id, name, undefined, expectedRevision);
      if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
      if (result.status === "not_found") return sendProblem(response, 404, "not_found");
      if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
      // Only the outcome and the revision it names leave. An answer outside the
      // contract is 503 although the name may already be kept; a retry then
      // reads already_saved for the same revision, or saved again with its requestKey.
      const body =
        result.status !== "ok"
          ? undefined
          : "revision" in result
            ? { outcome: result.outcome, revision: result.revision }
            : { outcome: result.outcome };
      if (body === undefined || !Value.Check(SCHEMA, body)) {
        const reason = body === undefined ? result.status : "answer outside the contract";
        reportServerError("route", new Error(reason), requestIdOf(response), ROUTE.id);
        return sendProblem(response, 503, "unavailable");
      }
      sendJson(response, 200, body);
    },
  };
}

export function createRevisionPointRouteFor({ withActor }: { withActor: WithActor }): Route {
  return createRevisionPointRoute(createRevisionPoint(withActor));
}
