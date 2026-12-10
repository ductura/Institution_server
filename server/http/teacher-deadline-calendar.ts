// GET /api/v1/teacher/deadline-calendar (teacher.deadline-calendar.get,
// NF-N-KAL-SRV, Ductus#2064): the deadlines and dates of the caller as teacher
// and mentor for a range of days, read by the port of server/database
// (createDeadlineCalendarReader): one statement per request.
//
// The HTTP edge only, as upcoming-deadlines.ts: Sec-Fetch-Site, when sent,
// exactly one same-origin (403); exactly the query from and to, two real days,
// from not after to, at most 92 days (422); a live session cookie (401); a
// caller that is not a teacher (403). A read the port cannot vouch for, and a
// throw, are 503.
import type { IncomingMessage } from "node:http";

import { teacherDeadlineCalendarGet } from "../contracts/index.ts";
import {
  createDeadlineCalendarReader,
  type DeadlineCalendarReader,
  isDeadlineCalendarRange,
} from "../database/index.ts";
import { liveSessionTokenFromCookie } from "../session/index.ts";

import type { Databases } from "./databases.ts";
import { reportServerError } from "./error-catalog.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { type Route, sendJson } from "./router.ts";

/** The range of the query, or null for anything but one from and one to that make a range. */
export function calendarRangeOf(
  request: Pick<IncomingMessage, "url">,
): { readonly from: string; readonly to: string } | null {
  const query = new URL(request.url ?? "/", "http://localhost").searchParams;
  const keys = [...query.keys()].sort();
  if (keys.length !== 2 || keys[0] !== "from" || keys[1] !== "to") return null;
  const from = query.getAll("from");
  const to = query.getAll("to");
  if (from.length !== 1 || to.length !== 1) return null;
  return isDeadlineCalendarRange(from[0]!, to[0]!) ? { from: from[0]!, to: to[0]! } : null;
}

export function createTeacherDeadlineCalendarRoute(read: DeadlineCalendarReader): Route {
  return {
    contract: teacherDeadlineCalendarGet,
    async handle(request, response) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const range = calendarRangeOf(request);
      if (range === null) return sendProblem(response, 422, "invalid_input");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      try {
        const answer = await read(token, range);
        if (answer.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (answer.status === "forbidden") return sendProblem(response, 403, "forbidden");
        if (answer.status !== "ok") return sendProblem(response, 503, "unavailable");
        sendJson(response, 200, { items: answer.items });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), teacherDeadlineCalendarGet.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The route over main's application withActor. */
export function createTeacherDeadlineCalendarRouteFor(
  main: Pick<Databases["main"], "withActor">,
): Route {
  return createTeacherDeadlineCalendarRoute(createDeadlineCalendarReader(main.withActor));
}
