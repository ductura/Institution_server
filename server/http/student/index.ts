// KOL-SRV-MODEL (Ductus#2064; Daniel 6 Dec 2026, "Stranica kolegija"): the course page of a
// student, GET /api/v1/student/courses/{courseId} (student.course.get).
//
// The session decides who asks; the database decides the relation (C-23). A teacher, another
// student, a course of another institution, an unknown and a malformed id read the same 404. A
// cross-site request is 403 before anything is read. Every answer is checked against its contract
// before it leaves; one outside it is 503 and reported.
import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import { createCoursePagePort, type CoursePagePort, type WithActor } from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

const CONTRACT = ROUTES.find((route) => route.id === "student.course.get")!;
const BODY = CONTRACT.responses.find((response) => response.status === 200)!.body!;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function createStudentCoursePageRoute(port: CoursePagePort): Route {
  return {
    contract: CONTRACT,
    async handle(request, response, params) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const raw = params?.courseId;
      if (raw === undefined || !UUID.test(raw)) return sendProblem(response, 404, "not_found");
      try {
        const answer = await port.readAsStudent(token, raw.toLowerCase());
        if (answer.status !== "read") {
          return answer.status === "unauthorized"
            ? sendProblem(response, 401, "unauthorized")
            : sendProblem(response, 404, "not_found");
        }
        const body = {
          course: answer.course,
          assignments: answer.assignments,
          passingRules: answer.passingRules,
        };
        if (Value.Check(BODY, body)) return sendJson(response, 200, body);
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          CONTRACT.id,
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CONTRACT.id);
      }
      sendProblem(response, 503, "unavailable");
    },
  };
}

/** The route over main's application withActor. */
export function createStudentCoursePageRouteFor(main: { withActor: WithActor }): Route {
  return createStudentCoursePageRoute(createCoursePagePort(main.withActor));
}
