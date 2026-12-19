// GET and PUT /api/v1/profile/away (profile.away.get and profile.away.put, POST-SRV-ODSUTNOST): the
// signed-in person's away period and note. The caller comes only from the session and the
// database keeps the period to its owner (forced RLS on identity.user_away, migration
// 20261225330000). A body outside the contract is 422 before the database; the database's own
// bounds (the dates, the note's characters) are its 422. An answer outside the contract or a throw
// is 503 and reported. The origin layer checks the PUT before it gets here.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ProfileAway, profileAwayGet, profileAwayPut } from "../../contracts/index.ts";
import {
  createAwayPort,
  type AwayPeriod,
  type AwayPort,
  type AwayResult,
  type WithActor,
} from "../../database/index.ts";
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

export type ProfileAwayRoutesOptions = {
  readonly port: AwayPort;
  /** Session activity for an accepted write (session/recordActivity). */
  readonly recordActivity?: (token: string) => Promise<unknown>;
};

/** The two routes over one away port. */
export function createProfileAwayRoutes({
  port,
  recordActivity: touch,
}: ProfileAwayRoutesOptions): Route[] {
  async function answer(
    response: ServerResponse,
    id: string,
    run: () => Promise<AwayResult>,
    onAccepted?: () => void,
  ): Promise<void> {
    try {
      const result = await run();
      if (result.status !== "ok") {
        return result.status === "unauthorized"
          ? sendProblem(response, 401, "unauthorized")
          : sendProblem(response, 422, "invalid_input");
      }
      if (Value.Check(ProfileAway, result.state)) {
        onAccepted?.();
        return sendJson(response, 200, result.state);
      }
      reportServerError(
        "route",
        new Error("answer outside the contract"),
        requestIdOf(response),
        id,
      );
    } catch (error) {
      reportServerError("route", error, requestIdOf(response), id);
    }
    return sendProblem(response, 503, "unavailable");
  }

  const read: Route = {
    contract: profileAwayGet,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      return answer(response, profileAwayGet.id, () => port.read(token));
    },
  };

  const write: Route = {
    contract: profileAwayPut,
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
        profileAwayPut.request.maxBodyBytes!,
        BODY_TIMEOUT_MS,
      );
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(profileAwayPut.request.body!, json.value)) {
        return sendProblem(response, 422, "invalid_input");
      }
      const { away } = json.value as { away: AwayPeriod | null };
      return answer(
        response,
        profileAwayPut.id,
        () => port.write(token, away),
        () => {
          if (touch !== undefined) void touch(token).catch(() => undefined);
        },
      );
    },
  };

  return [read, write];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createProfileAwayRoutesFor(main: { withActor: WithActor }): Route[] {
  return createProfileAwayRoutes({
    port: createAwayPort(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
