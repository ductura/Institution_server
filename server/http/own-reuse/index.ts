// GET /api/v1/student/works/{documentId}/own-reuse/{earlierDocumentId}
// (student.work-own-reuse.get, ED-NOV-05-SRV): where a student's work repeats
// their own earlier submitted work. The HTTP edge only: same-origin fetch (403),
// a live session (401), the two path ids (a malformed one is the same 404 as
// another's work, C-23), the database's answer on whose works they are, a place
// under the limits, then server/evidence/own-reuse. A request refused by the
// database costs no place, and none is held while it decides. Neither the texts
// nor the places are logged.
import {
  isWorkId,
  OWN_REUSE_AT_ONCE,
  OWN_REUSE_PER_WINDOW,
  OWN_REUSE_WINDOW_MINUTES,
  studentWorkOwnReuseGet,
  workIdFromPath,
} from "../../contracts/index.ts";
import {
  type ActorReader,
  createOwnReuseReader,
  type OwnReuseReader,
  type OwnReuseRecord,
  type WithActor,
} from "../../database/index.ts";
import { type OwnReuseAnswer, readOwnReuse } from "../../evidence/index.ts";
import type { InstitutionEvidencePayloadReader } from "../../external/storage/index.ts";
import { liveSessionTokenFromCookie, sessionPrincipal } from "../../session/index.ts";
import { createPersonLimits, type PersonLimits } from "../../traffic/index.ts";
import { reportServerError, requestIdOf, type Route, sendJson, sendProblem } from "../index.ts";
import { createTextReplayers } from "../work-compare/index.ts";

const CONTRACT = studentWorkOwnReuseGet;
/** The wait named when only a running comparison stands in the way. */
const BUSY_RETRY_SECONDS = 5;
/** The most comparisons at the same time, of all people together. */
export const OWN_REUSE_RUNNING_MAX = 2;

export type OwnReuseRouteDeps = {
  readonly actors: ActorReader;
  readonly works: OwnReuseReader;
  readonly limits: PersonLimits;
  compare(current: OwnReuseRecord, earlier: OwnReuseRecord): Promise<OwnReuseAnswer>;
};

export function createOwnReuseLimits(now?: () => number): PersonLimits {
  return createPersonLimits(
    {
      windowMs: OWN_REUSE_WINDOW_MINUTES * 60_000,
      perWindow: OWN_REUSE_PER_WINDOW,
      atOnce: OWN_REUSE_AT_ONCE,
      busyRetrySeconds: BUSY_RETRY_SECONDS,
      runningMax: OWN_REUSE_RUNNING_MAX,
    },
    now,
  );
}

export function createOwnReuseRoute(deps: OwnReuseRouteDeps): Route {
  return {
    contract: CONTRACT,
    async handle(request, response, params) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      try {
        const person = await sessionPrincipal(token, deps.actors);
        if (person.kind === "unverified") return sendProblem(response, 503, "unavailable");
        if (person.kind !== "signed-in") return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        const earlierId = workIdFromPath(params?.earlierDocumentId ?? "");
        if (
          documentId === null ||
          earlierId === null ||
          !isWorkId(documentId) ||
          !isWorkId(earlierId)
        ) {
          return sendProblem(response, 404, "not_found");
        }
        const sources = await deps.works.readSources(token, documentId, earlierId);
        if (sources.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (sources.status === "not_found") return sendProblem(response, 404, "not_found");
        if (sources.status === "not_text") return sendProblem(response, 422, "invalid_input");
        if (sources.status !== "found") throw new Error("own reuse unavailable: record");

        const place = deps.limits.enter(person.scope);
        if (!place.ok) {
          response.setHeader("Retry-After", String(place.retryAfter));
          return sendProblem(response, 429, "too_many_attempts");
        }
        try {
          const finish = deps.limits.start();
          if (finish === null) {
            response.setHeader("Retry-After", String(BUSY_RETRY_SECONDS));
            return sendProblem(response, 503, "unavailable");
          }
          try {
            const answer = await deps.compare(sources.current, sources.earlier);
            if (answer.status === "unavailable") {
              throw new Error(`own reuse unavailable: ${answer.reason}`);
            }
            if (answer.status !== "ok") {
              const code = answer.status === "too_large" ? "too_large" : "invalid_input";
              return sendProblem(response, 422, code);
            }
            return sendJson(response, 200, { places: answer.places, more: answer.more });
          } finally {
            finish();
          }
        } finally {
          place.leave();
        }
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The route over main's session (withActor) and the storage of every institution. */
export function createOwnReuseRouteFor(
  main: { readonly withActor: WithActor; readonly actorReader: ActorReader },
  storage: { readonly payloads: InstitutionEvidencePayloadReader },
): Route {
  const deps = { payloads: storage.payloads, replayers: createTextReplayers() };
  return createOwnReuseRoute({
    actors: main.actorReader,
    works: createOwnReuseReader(main.withActor),
    limits: createOwnReuseLimits(),
    compare: (current, earlier) => readOwnReuse(deps, current, earlier),
  });
}
