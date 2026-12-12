// GET /api/v1/student/assignments/{assignmentId}/writing-pace
// (student.assignment-writing-pace.get, SRV-TEMPO-PISANJA-RUTA, Ductus#2071): the caller's writing
// pace on one assignment. The HTTP edge only, as student-assignments-progress.ts: Sec-Fetch-Site,
// when sent, exactly one same-origin (403), then a live session cookie (401). Who may is the
// database's: a teacher, another course, another institution, an unknown and a malformed id are the
// same 404. A read the port cannot vouch for, a body outside the contract and a throw are 503.
import { Value } from "@sinclair/typebox/value";

import { studentAssignmentWritingPaceGet } from "../../contracts/index.ts";
import {
  createWritingPaceReader,
  type WithActor,
  type WritingPaceReader,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

const CONTRACT = studentAssignmentWritingPaceGet;
const BODY = CONTRACT.responses[0].body;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export function createWritingPaceRoute(read: WritingPaceReader): Route {
  return {
    contract: CONTRACT,
    async handle(request, response, params) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const assignmentId = params?.assignmentId ?? "";
      if (!UUID.test(assignmentId)) return sendProblem(response, 404, "not_found");
      try {
        const answer = await read(token, assignmentId);
        if (answer.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (answer.status === "not_found") return sendProblem(response, 404, "not_found");
        if (answer.status === "ok") {
          if (Value.Check(BODY, answer.pace)) return sendJson(response, 200, answer.pace);
          reportServerError(
            "route",
            new Error("answer outside the contract"),
            requestIdOf(response),
            CONTRACT.id,
          );
        }
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CONTRACT.id);
      }
      sendProblem(response, 503, "unavailable");
    },
  };
}

/** The route over main's application withActor. */
export function createWritingPaceRouteFor(main: { withActor: WithActor }): Route {
  return createWritingPaceRoute(createWritingPaceReader(main.withActor));
}
