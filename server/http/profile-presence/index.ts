// GET and PUT /api/v1/profile/presence (profile.presence.get and
// profile.presence.put, SRV-STANJE): the signed-in person's presence. The
// caller comes only from the session and the database keeps the state to its
// owner (forced RLS). A body outside {status} is 422, an answer outside the
// contract or a throw is 503 and reported. The origin layer checks the PUT
// before it gets here.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import type { WithActor } from "../../database/index.ts";
import {
  isPresenceBody,
  readPresence,
  writePresence,
  type PresenceOutcome,
} from "../../profile/index.ts";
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

const BODY_TIMEOUT_MS = 5_000;
const GET_ID = "profile.presence.get";
const PUT_ID = "profile.presence.put";

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  const body = contract?.responses.find((r) => r.status === 200)?.body;
  if (contract === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body };
}

export type ProfilePresenceRoutesOptions = {
  readonly withActor: WithActor;
  /** Session activity for an accepted write (session/recordActivity). */
  readonly recordActivity?: (token: string) => Promise<unknown>;
};

/** The two routes over one application withActor. */
export function createProfilePresenceRoutes({
  withActor,
  recordActivity: touch,
}: ProfilePresenceRoutesOptions): Route[] {
  const get = contractOf(GET_ID);
  const put = contractOf(PUT_ID);

  async function answer(
    response: ServerResponse,
    id: string,
    body: typeof get.body,
    run: () => Promise<PresenceOutcome>,
    token: string,
  ): Promise<void> {
    try {
      const outcome = await run();
      if (outcome.kind === "unauthorized") return sendProblem(response, 401, "unauthorized");
      if (outcome.kind === "invalid") return sendProblem(response, 422, "invalid_input");
      if (outcome.kind === "ok") {
        const reply = { status: outcome.status };
        if (Value.Check(body, reply)) {
          if (id === PUT_ID && touch !== undefined) void touch(token).catch(() => undefined);
          return sendJson(response, 200, reply);
        }
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          id,
        );
      }
    } catch (error) {
      reportServerError("route", error, requestIdOf(response), id);
    }
    return sendProblem(response, 503, "unavailable");
  }

  const read: Route = {
    contract: get.contract,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      return answer(response, GET_ID, get.body, () => readPresence(token, withActor), token);
    },
  };

  const write: Route = {
    contract: put.contract,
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
      const raw = await readBodyWithLimit(
        request,
        put.contract.request.maxBodyBytes!,
        BODY_TIMEOUT_MS,
      );
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!isPresenceBody(json.value)) return sendProblem(response, 422, "invalid_input");
      const { status } = json.value;
      return answer(
        response,
        PUT_ID,
        put.body,
        () => writePresence(token, status, withActor),
        token,
      );
    },
  };

  return [read, write];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createProfilePresenceRoutesFor(main: { withActor: WithActor }): Route[] {
  return createProfilePresenceRoutes({
    withActor: main.withActor,
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
