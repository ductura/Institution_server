// NF-O-VERZIJA-SRV: the operator's read of the state of this build, with the
// release (tag, commit, build time) as additive field `release`.
//   GET /api/v1/ops/status   ops.status.get
// An operator path: step 8 of the pipeline lets only a listed operator with a
// confirmed second factor reach this handler. The public status never carries
// these values. The release is read once at start by releaseOf
// (server/config/release.ts) and handed in.
import { Value } from "@sinclair/typebox/value";

import { API_VERSION, MIN_CLIENT_VERSION, opsStatus } from "../../contracts/index.ts";
import type { ActorReader } from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

const BODY = opsStatus.responses[0]!.body!;

export function createOpsStatusRouteFor(
  { actorReader }: { actorReader: Pick<ActorReader, "currentActor"> },
  build: {
    readonly serverVersion: string;
    readonly release: {
      readonly tag: string | null;
      readonly commit: string | null;
      readonly builtAt: string | null;
    };
  },
): Route {
  return {
    contract: opsStatus,
    async handle(request, response) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthenticated");
      if ((request.url ?? "").includes("?")) return sendProblem(response, 422, "invalid_input");
      try {
        const { userId } = await actorReader.currentActor(token);
        if (userId === null) return sendProblem(response, 401, "unauthenticated");
        const body = {
          apiVersion: API_VERSION,
          serverVersion: build.serverVersion,
          minClientVersion: MIN_CLIENT_VERSION,
          release: build.release,
        };
        if (!Value.Check(BODY, body)) throw new Error("invalid ops status");
        sendJson(response, 200, body);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), opsStatus.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}
