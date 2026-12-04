// GET /api/v1/student/assignment-progress (student.assignment-progress.get,
// SRV-MOJI-ZADACI-NAPREDAK, Ductus#2063 c.7411124023): how far the caller's own
// work on each assignment is, for "Moji zadaci". The HTTP edge only, as
// student-my-assignments.ts: Sec-Fetch-Site, when sent, exactly one
// same-origin (403), then a live session cookie (401); a read the port cannot
// vouch for, a body the contract does not take, and a throw are 503.
import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../contracts/index.ts";
import {
  createStudentAssignmentsProgressReader,
  type StudentAssignmentsProgressReader,
  type WithActor,
} from "../database/index.ts";
import { liveSessionTokenFromCookie } from "../session/index.ts";

import { reportServerError } from "./error-catalog.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { sendJson, type Route } from "./router.ts";

const CONTRACT = ROUTES.find((route) => route.id === "student.assignment-progress.get")!;
const BODY = CONTRACT.responses.find((response) => response.status === 200)!.body!;

export function createStudentAssignmentsProgressRoute(
  read: StudentAssignmentsProgressReader,
): Route {
  return {
    contract: CONTRACT,
    async handle(request, response) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      try {
        const answer = await read(token);
        if (answer.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (answer.status === "ok") {
          const body = { assignments: answer.assignments };
          if (Value.Check(BODY, body)) return sendJson(response, 200, body);
        }
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CONTRACT.id);
      }
      sendProblem(response, 503, "unavailable");
    },
  };
}

/** The route over main's application withActor. */
export function createStudentAssignmentsProgressRouteFor(main: { withActor: WithActor }): Route {
  return createStudentAssignmentsProgressRoute(
    createStudentAssignmentsProgressReader(main.withActor),
  );
}
