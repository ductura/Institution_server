// GET /api/v1/institution/work-access (NF-A-TRAG-PRISTUPA-SRV, Ductus#2071;
// contract institution.work-access.get): the institution's audit trail of the
// openings of works, for a confirmed administrator, by pages of 50, filtered
// by work, person and period. Who may read it, the institution and the 404 of
// another institution's work or person are the database's
// (app.institution_work_access). The edge as institution.action-log.get:
// Sec-Fetch-Site, when sent, exactly one same-origin (403), then a live
// session cookie (401), then the query (422). A success is recorded as
// log_read on the institution in the action record; a refusal is not. An
// answer outside the contract, or a throw, is 503 and the throw is reported.
import { Value } from "@sinclair/typebox/value";

import {
  institutionWorkAccessGet,
  WORK_ACCESS_TRAIL_MAX_PAGE,
  WORK_ACCESS_TRAIL_PAGE_SIZE,
} from "../../contracts/index.ts";
import {
  createWorkAccessTrail,
  type WithActor,
  type WorkAccessTrail,
  type WorkAccessTrailFilter,
} from "../../database/index.ts";
import type { ActionRecorder } from "../../log/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

const BODY = institutionWorkAccessGet.responses[0]!.body!;
const QUERY = institutionWorkAccessGet.request.query!;
const NAMES: ReadonlySet<string> = new Set(["documentId", "personId", "since", "until", "page"]);

export type WorkAccessTrailOptions = {
  /** KONZ-ZAPIS-SRV: the action record; without it no read is recorded. */
  readonly record?: ActionRecorder;
};

/** A Date.toISOString instant that names a real moment exactly (no 2026-02-30). */
function instantOf(value: string | undefined): string | null | undefined {
  if (value === undefined) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? value : undefined;
}

/**
 * The filter of the query after `?`, or undefined (422) for a repeated or
 * unknown name, a value the contract refuses, a day that does not exist, or
 * since not before until.
 */
export function workAccessTrailFilterOf(search: string): WorkAccessTrailFilter | undefined {
  const seen: Record<string, string> = {};
  for (const [name, value] of new URLSearchParams(search)) {
    if (!NAMES.has(name) || Object.hasOwn(seen, name)) return undefined;
    seen[name] = value;
  }
  if (!Value.Check(QUERY, seen)) return undefined;
  const since = instantOf(seen.since);
  const until = instantOf(seen.until);
  if (since === undefined || until === undefined) return undefined;
  if (since !== null && until !== null && Date.parse(since) >= Date.parse(until)) return undefined;
  const page = Number(seen.page ?? "1");
  if (!Number.isSafeInteger(page) || page < 1 || page > WORK_ACCESS_TRAIL_MAX_PAGE)
    return undefined;
  return {
    documentId: seen.documentId ?? null,
    personId: seen.personId ?? null,
    since,
    until,
    offset: (page - 1) * WORK_ACCESS_TRAIL_PAGE_SIZE,
    limit: WORK_ACCESS_TRAIL_PAGE_SIZE,
  };
}

export function createWorkAccessTrailRoute(
  trail: WorkAccessTrail,
  options: WorkAccessTrailOptions = {},
): Route {
  return {
    contract: institutionWorkAccessGet,
    async handle(request, response) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const target = request.url ?? "";
      const queryAt = target.indexOf("?");
      const filter = workAccessTrailFilterOf(queryAt >= 0 ? target.slice(queryAt + 1) : "");
      if (filter === undefined) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await trail.read(token, filter);
        switch (result.status) {
          case "ok":
            break;
          case "unauthenticated":
            return sendProblem(response, 401, "unauthorized");
          case "forbidden":
            return sendProblem(response, 403, "forbidden");
          case "not_found":
            return sendProblem(response, 404, "not_found");
          case "invalid":
            // The route checked the query; the database refusing it is a fault.
            throw new Error("work access trail: input refused after the route's check");
          default:
            return sendProblem(response, 503, "unavailable");
        }
        const page = filter.offset / WORK_ACCESS_TRAIL_PAGE_SIZE + 1;
        const answer = {
          entries: result.entries,
          page,
          pageSize: WORK_ACCESS_TRAIL_PAGE_SIZE,
          nextPage: result.more && page < WORK_ACCESS_TRAIL_MAX_PAGE ? page + 1 : null,
        };
        if (!Value.Check(BODY, answer)) {
          throw new Error("work access trail: answer outside the contract");
        }
        sendJson(response, 200, answer);
        options.record?.({
          actorKind: "account",
          actorId: result.viewer.userId,
          actorRole: "institution_admin",
          action: "log_read",
          subjectKind: "institution",
          subjectId: result.viewer.institutionId,
          requestId: requestIdOf(response),
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), institutionWorkAccessGet.id);
        if (!response.headersSent) sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The route over main's application withActor; server/server.ts mounts it. */
export function createWorkAccessTrailRouteFor(
  main: { withActor: WithActor },
  options: WorkAccessTrailOptions = {},
): Route {
  return createWorkAccessTrailRoute(createWorkAccessTrail(main.withActor), options);
}
