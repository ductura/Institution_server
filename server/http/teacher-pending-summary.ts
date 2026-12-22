// GET /api/v1/teacher/pending-summary and its second version
// (teacher.pending-summary.get, teacher.pending-summary-second.get;
// NTE-PLO-1-SRV and ARH-S8c, Ductus#2077): what waits for the caller as teacher, read by
// the port of server/database (createPendingSummaryReader).
//
// The HTTP edge only, as teacher-deadline-calendar.ts: Sec-Fetch-Site, when
// sent, exactly one same-origin (403); no query (422); a live session cookie
// (401); a caller that is not a teacher (403). A read the port cannot vouch
// for, and a throw, are 503. The first version has no shape for a work whose
// name is withheld, so it is 503 while one waits; the second one sends it.
import { teacherPendingSummaryGet, teacherPendingSummaryV2Get } from "../contracts/index.ts";
import { createPendingSummaryReader, type PendingSummaryReader } from "../database/index.ts";
import { liveSessionTokenFromCookie } from "../session/index.ts";

import type { Databases } from "./databases.ts";
import { reportServerError } from "./error-catalog.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { type Route, sendJson } from "./router.ts";

function pendingSummaryRoute(
  contract: typeof teacherPendingSummaryGet | typeof teacherPendingSummaryV2Get,
  read: PendingSummaryReader,
): Route {
  const sendsWithheld = contract.id === teacherPendingSummaryV2Get.id;
  return {
    contract,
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
        if (answer.withheld && !sendsWithheld) return sendProblem(response, 503, "unavailable");
        sendJson(response, 200, answer.summary);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}

export function createTeacherPendingSummaryRoutes(read: PendingSummaryReader): Route[] {
  return [teacherPendingSummaryGet, teacherPendingSummaryV2Get].map((contract) =>
    pendingSummaryRoute(contract, read),
  );
}

/** The routes over main's application withActor. */
export function createTeacherPendingSummaryRoutesFor(
  main: Pick<Databases["main"], "withActor">,
): Route[] {
  return createTeacherPendingSummaryRoutes(createPendingSummaryReader(main.withActor));
}
