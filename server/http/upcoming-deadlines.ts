// GET /api/v1/me/upcoming-deadlines (profile.upcoming-deadlines.get,
// FUN-ROKOVI-LJUSKA-SRV, Ductus#2063): the caller's nearest deadlines for the
// narrow rail of the shell, read on every page. The read is the port of
// server/database (createUpcomingDeadlinesReader): one statement per request.
//
// The HTTP edge only, as student-assignments.ts: Sec-Fetch-Site, when sent,
// exactly one same-origin (403); a query other than nothing or one limit=1..5
// (422); a live session cookie (401). A read the port cannot vouch for, and a
// throw, are 503.
import type { IncomingMessage } from "node:http";

import { UPCOMING_DEADLINES_LIMIT, upcomingDeadlinesGet } from "../contracts/index.ts";
import { createUpcomingDeadlinesReader, type UpcomingDeadlinesReader } from "../database/index.ts";
import { liveSessionTokenFromCookie } from "../session/index.ts";

import type { Databases } from "./databases.ts";
import { reportServerError } from "./error-catalog.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { type Route, sendJson } from "./router.ts";

/** The limit of the query: the default for none, null for anything but one limit=1..5. */
export function limitOf(request: Pick<IncomingMessage, "url">): number | null {
  const query = new URL(request.url ?? "/", "http://localhost").searchParams;
  const keys = [...query.keys()];
  if (keys.length === 0) return UPCOMING_DEADLINES_LIMIT.default;
  if (keys.length !== 1 || keys[0] !== "limit") return null;
  const value = query.get("limit") ?? "";
  if (!/^[1-5]$/u.test(value)) return null;
  return Number(value);
}

export function createUpcomingDeadlinesRoute(read: UpcomingDeadlinesReader): Route {
  return {
    contract: upcomingDeadlinesGet,
    async handle(request, response) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const limit = limitOf(request);
      if (limit === null) return sendProblem(response, 422, "invalid_input");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      try {
        const answer = await read(token, limit);
        if (answer.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (answer.status !== "ok") return sendProblem(response, 503, "unavailable");
        sendJson(response, 200, { items: answer.items });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), upcomingDeadlinesGet.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The route over main's application withActor. */
export function createUpcomingDeadlinesRouteFor(main: Pick<Databases["main"], "withActor">): Route {
  return createUpcomingDeadlinesRoute(createUpcomingDeadlinesReader(main.withActor));
}
