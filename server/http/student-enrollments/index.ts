// GET /api/v1/student/enrollments (student.enrollments.get, SRV-STUDENT-KOLEGIJI,
// Ductus#2063): the courses the caller is enrolled in, also those without an
// assignment yet, so a course enrolled with a code is found again. The HTTP
// edge of student-my-assignments.ts: Sec-Fetch-Site, when sent, exactly one
// same-origin (403), then a live session cookie (401); a read the port cannot
// vouch for, and a throw, are 503. The read is server/institution.
import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import type { WithActor } from "../../database/index.ts";
import { readStudentEnrollments, type StudentEnrollmentsRead } from "../../institution/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

const CONTRACT = ROUTES.find((route) => route.id === "student.enrollments.get")!;
const BODY = CONTRACT.responses.find((response) => response.status === 200)!.body!;

export type StudentEnrollmentsReader = (token: string) => Promise<StudentEnrollmentsRead>;

export function createStudentEnrollmentsRoute(read: StudentEnrollmentsReader): Route {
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
        if (answer.kind === "unauthorized") return sendProblem(response, 401, "unauthorized");
        if (answer.kind === "ok") {
          const body = { enrollments: answer.enrollments };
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
export function createStudentEnrollmentsRouteFor(main: { withActor: WithActor }): Route {
  return createStudentEnrollmentsRoute((token) => readStudentEnrollments(main.withActor, token));
}
