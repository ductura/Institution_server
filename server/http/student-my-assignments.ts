import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../contracts/index.ts";
import {
  createMyAssignmentsReader,
  type MyAssignmentsReader,
  type WithActor,
} from "../database/index.ts";
import { liveSessionTokenFromCookie } from "../session/index.ts";

import { reportServerError } from "./error-catalog.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { sendJson, type Route } from "./router.ts";

const CONTRACT = ROUTES.find((route) => route.id === "student.my-assignments.get")!;
const BODY = CONTRACT.responses.find((response) => response.status === 200)!.body!;

export function createStudentMyAssignmentsRoute(read: MyAssignmentsReader): Route {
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

export function createStudentMyAssignmentsRouteFor(main: { withActor: WithActor }): Route {
  return createStudentMyAssignmentsRoute(createMyAssignmentsReader(main.withActor));
}
