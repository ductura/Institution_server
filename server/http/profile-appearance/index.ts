// The actor is always the caller. Origin checks precede this handler.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import type { WithActor } from "../../database/index.ts";
import {
  isAppearanceBody,
  accountAppearance,
  type AppearanceOutcome,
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
const GET_ID = "profile.appearance.get";
const PUT_ID = "profile.appearance.put";

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  const body = contract?.responses.find((r) => r.status === 200)?.body;
  if (contract === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body };
}

export type ProfileAppearanceRoutesOptions = {
  readonly withActor: WithActor;
  /** Session activity for an accepted write (session/recordActivity). */
  readonly recordActivity?: (token: string) => Promise<unknown>;
};

/** The two routes over one application withActor. */
export function createProfileAppearanceRoutes({
  withActor,
  recordActivity: touch,
}: ProfileAppearanceRoutesOptions): Route[] {
  const get = contractOf(GET_ID);
  const put = contractOf(PUT_ID);

  async function answer(
    response: ServerResponse,
    id: string,
    body: typeof get.body,
    run: () => Promise<AppearanceOutcome>,
    token: string,
  ): Promise<void> {
    try {
      const outcome = await run();
      if (outcome.kind === "unauthorized") return sendProblem(response, 401, "unauthorized");
      if (id === PUT_ID && outcome.kind === "conflict")
        return sendProblem(response, 409, "conflict");
      if (id === PUT_ID && outcome.kind === "invalid")
        return sendProblem(response, 422, "invalid_input");
      if (outcome.kind === "ok") {
        const reply = outcome.value;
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
      return answer(response, GET_ID, get.body, () => accountAppearance(token, withActor), token);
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
      if (!isAppearanceBody(json.value)) return sendProblem(response, 422, "invalid_input");
      const input = json.value;
      return answer(
        response,
        PUT_ID,
        put.body,
        () => accountAppearance(token, withActor, input),
        token,
      );
    },
  };

  return [read, write];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createProfileAppearanceRoutesFor(main: { withActor: WithActor }): Route[] {
  return createProfileAppearanceRoutes({
    withActor: main.withActor,
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
