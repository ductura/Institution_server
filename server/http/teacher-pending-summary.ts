// GET /api/v1/teacher/pending-summary (teacher.pending-summary.get,
// NTE-PLO-1-SRV, Ductus#2077): what waits for the caller as teacher, read by
// the port of server/database (createPendingSummaryReader).
//
// The HTTP edge only, as teacher-deadline-calendar.ts: Sec-Fetch-Site, when
// sent, exactly one same-origin (403); no query (422); a live session cookie
// (401); a caller that is not a teacher (403). A read the port cannot vouch
// for, and a throw, are 503.
import { teacherPendingSummaryGet } from "../contracts/index.ts";
import { createPendingSummaryReader, type PendingSummaryReader } from "../database/index.ts";
import { liveSessionTokenFromCookie } from "../session/index.ts";

import type { Databases } from "./databases.ts";
import { reportServerError } from "./error-catalog.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { type Route, sendJson } from "./router.ts";

export function createTeacherPendingSummaryRoute(read: PendingSummaryReader): Route {
  return {
    contract: teacherPendingSummaryGet,
    async handle(request, response) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const query = new URL(request.url ?? "/", "http://localhost").searchParams;
      if ([...query.keys()].length > 0) return sendProblem(response, 422, "invalid_input");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      try {
        const answer = await read(token);
        if (answer.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (answer.status === "forbidden") return sendProblem(response, 403, "forbidden");
        if (answer.status !== "ok") return sendProblem(response, 503, "unavailable");
        sendJson(response, 200, answer.summary);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), teacherPendingSummaryGet.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The route over main's application withActor. */
export function createTeacherPendingSummaryRouteFor(
  main: Pick<Databases["main"], "withActor">,
): Route {
  return createTeacherPendingSummaryRoute(createPendingSummaryReader(main.withActor));
}
