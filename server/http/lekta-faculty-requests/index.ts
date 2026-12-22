// SRV-LEKTA-ZAHTJEV-USTANOVE: the HTTP edge of lekta.faculty-requests.post and
// app-admin.lekta-faculty-requests.get, Lekta's waiting list. The caller comes from the
// session; who may is the database's. Any signed-in account sends a request; a body outside the
// contract is 422 before the database, a name the database refuses 422 from it, the fourth
// request of a UTC day 429. Only the application administrator reads the list, anyone else 403;
// a read from another site is 403. A throw is 503 and is reported.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  appAdminLektaFacultyRequestsGet,
  lektaFacultyRequestsPost,
  type LektaFacultyRequestInput,
} from "../../contracts/index.ts";
import { createLektaFacultyRequests, type WithActor } from "../../database/index.ts";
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

function unavailable(response: ServerResponse, route: string, error: unknown): void {
  reportServerError("route", error, requestIdOf(response), route);
  sendProblem(response, 503, "unavailable");
}

type KeyedInput = LektaFacultyRequestInput & { readonly requestKey?: string | undefined };
type Body = { ok: true; input: KeyedInput } | { ok: false };

/** The JSON body of a request, checked against the contract; refused if not. */
async function inputOf(request: IncomingMessage, response: ServerResponse): Promise<Body> {
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
    refuse(response, 415, "unsupported_media_type");
    return { ok: false };
  }
  const raw = await readBodyWithLimit(
    request,
    lektaFacultyRequestsPost.request.maxBodyBytes ?? 0,
    BODY_TIMEOUT_MS,
  );
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return { ok: false };
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return { ok: false };
  }
  if (!Value.Check(lektaFacultyRequestsPost.request.body!, json.value)) {
    sendProblem(response, 422, "invalid_input");
    return { ok: false };
  }
  const input = json.value as KeyedInput;
  return { ok: true, input: { ...input, requestKey: input.requestKey?.toLowerCase() } };
}

export function createLektaFacultyRequestRoutesFor({
  withActor,
}: {
  withActor: WithActor;
}): Route[] {
  const requests = createLektaFacultyRequests(withActor);
  return [
    {
      contract: lektaFacultyRequestsPost,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const body = await inputOf(request, response);
        if (!body.ok) return;
        try {
          const result = await requests.send(token, body.input);
          if (result.status === "unauthorized") return sendProblem(response, 401, "unauthorized");
          if (result.status === "invalid_input") return sendProblem(response, 422, "invalid_input");
          if (result.status === "too_many_attempts") {
            return sendProblem(response, 429, "too_many_attempts");
          }
          response.writeHead(204, { "cache-control": "no-store" });
          response.end();
        } catch (error) {
          return unavailable(response, lektaFacultyRequestsPost.id, error);
        }
        void recordActivity(token, withActor).catch(() => undefined);
      },
    },
    {
      contract: appAdminLektaFacultyRequestsGet,
      async handle(request, response) {
        const site = request.headersDistinct["sec-fetch-site"];
        if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
          return sendProblem(response, 403, "forbidden");
        }
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        try {
          const result = await requests.list(token);
          if (result.status === "unauthorized") return sendProblem(response, 401, "unauthorized");
          if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
          sendJson(response, 200, { requests: result.requests });
        } catch (error) {
          unavailable(response, appAdminLektaFacultyRequestsGet.id, error);
        }
      },
    },
  ];
}
