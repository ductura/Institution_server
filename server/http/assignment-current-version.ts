import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../contracts/index.ts";
import { readAssignmentCurrentVersion, readMentorshipAssignment } from "../institution/index.ts";
import { liveSessionTokenFromCookie } from "../session/index.ts";

import type { Databases } from "./databases.ts";
import { reportServerError } from "./error-catalog.ts";
import { decodeOnce } from "./institution-courses.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { type Route, sendJson } from "./router.ts";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu;

type Main = Pick<Databases["main"], "withActor">;

/** The assignment of a course, for its teachers. */
export const createAssignmentCurrentVersionRouteFor = (main: Main): Route =>
  currentVersionRoute(main, "institution.assignment.get", readAssignmentCurrentVersion);

/** ARH-S9a: the assignment of a mentorship, for its mentor. */
export const createMentorshipAssignmentRouteFor = (main: Main): Route =>
  currentVersionRoute(main, "mentorship.assignment.get", readMentorshipAssignment);

function currentVersionRoute(
  main: Main,
  id: "institution.assignment.get" | "mentorship.assignment.get",
  read: typeof readAssignmentCurrentVersion,
): Route {
  const contract = ROUTES.find((route) => route.id === id)!;
  const body = contract.responses.find((response) => response.status === 200)!.body;
  return {
    contract,
    async handle(request, response, params) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const assignmentId = decodeOnce(params?.assignmentId);
      if (!UUID.test(assignmentId)) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await read(main.withActor, token, assignmentId.toLowerCase());
        if (result.kind === "unauthorized") return sendProblem(response, 401, "unauthorized");
        if (result.kind === "not_found") return sendProblem(response, 404, "not_found");
        if (typeof body !== "object" || !Value.Check(body, result.body)) {
          throw new Error("current assignment answer outside its contract");
        }
        sendJson(response, 200, result.body);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}
