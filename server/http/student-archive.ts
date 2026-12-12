// GET /api/v1/student/archive (student.archive.get, NF-S-ARHIVA-SRV,
// Ductus#2071): the caller's own works, also of a course left. The HTTP edge
// only, as student-assignments-progress.ts: Sec-Fetch-Site, when sent, exactly
// one same-origin (403), then a live session cookie (401); a read the port
// cannot vouch for, a body the contract does not take, and a throw are 503.
import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../contracts/index.ts";
import {
  createStudentArchiveReader,
  type StudentArchiveReader,
  type WithActor,
} from "../database/index.ts";
import { liveSessionTokenFromCookie } from "../session/index.ts";

import { reportServerError } from "./error-catalog.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { sendJson, type Route } from "./router.ts";

const CONTRACT = ROUTES.find((route) => route.id === "student.archive.get")!;
const BODY = CONTRACT.responses.find((response) => response.status === 200)!.body!;

export function createStudentArchiveRoute(read: StudentArchiveReader): Route {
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
          const body = { works: answer.works };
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
export function createStudentArchiveRouteFor(main: { withActor: WithActor }): Route {
  return createStudentArchiveRoute(createStudentArchiveReader(main.withActor));
}
