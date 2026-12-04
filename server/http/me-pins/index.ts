// GET and PUT /api/v1/me/pins (me.pins.get and me.pins.put, SRV-ME-PINS): the
// signed-in person's pinned places. The caller comes only from the session and
// the database keeps the list to its owner (forced RLS). A body the rule
// refuses is 422 with the code of what is wrong, an answer outside the
// contract or a throw is 503 and reported. The origin layer checks the PUT
// before it gets here.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import type { WithActor } from "../../database/index.ts";
import {
  pinsRefusal,
  readPins,
  writePins,
  type Pin,
  type PinsOutcome,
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
const GET_ID = "me.pins.get";
const PUT_ID = "me.pins.put";

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  const body = contract?.responses.find((r) => r.status === 200)?.body;
  if (contract === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body };
}

export type MePinsRoutesOptions = {
  readonly withActor: WithActor;
  /** Session activity for an accepted write (session/recordActivity). */
  readonly recordActivity?: (token: string) => Promise<unknown>;
};

/** The two routes over one application withActor. */
export function createMePinsRoutes({
  withActor,
  recordActivity: touch,
}: MePinsRoutesOptions): Route[] {
  const get = contractOf(GET_ID);
  const put = contractOf(PUT_ID);
  const input = put.contract.request.body;
  if (input === undefined) throw new Error(`no request body of ${PUT_ID}`);

  async function answer(
    response: ServerResponse,
    id: string,
    body: typeof get.body,
    run: () => Promise<PinsOutcome>,
    token: string,
  ): Promise<void> {
    try {
      const outcome = await run();
      if (outcome.kind === "unauthorized") return sendProblem(response, 401, "unauthorized");
      if (outcome.kind === "invalid") return sendProblem(response, 422, "invalid_input");
      if (outcome.kind === "ok") {
        const reply = { pins: outcome.pins };
        // The contract cannot say "no '//'"; the domain rule holds the answer too.
        if (Value.Check(body, reply) && pinsRefusal(reply) === null) {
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
      return answer(response, GET_ID, get.body, () => readPins(token, withActor), token);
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
      // The rule names what is wrong; the closed schema is checked as well.
      const refusal = pinsRefusal(json.value);
      if (refusal !== null || !Value.Check(input, json.value)) {
        return sendProblem(response, 422, refusal ?? "invalid_input");
      }
      const { pins } = json.value as { pins: Pin[] };
      return answer(response, PUT_ID, put.body, () => writePins(token, pins, withActor), token);
    },
  };

  return [read, write];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createMePinsRoutesFor(main: { withActor: WithActor }): Route[] {
  return createMePinsRoutes({
    withActor: main.withActor,
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
