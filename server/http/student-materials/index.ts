// GET /api/v1/student/materials (student.materials.list.get, SRV-STU-GRADIVO-SVE, Ductus#2071):
// every material of the weekly plans of the courses the caller is enrolled in, for the student's
// search. Sec-Fetch-Site, when sent, exactly one same-origin (403), then a live session cookie
// (401); a read the port cannot vouch for, an answer outside the contract and a throw are 503.
// The read is server/database/student-materials.ts.
import { Value } from "@sinclair/typebox/value";

import { studentMaterialsListGet } from "../../contracts/index.ts";
import {
  readStudentMaterials,
  type StudentMaterialsRead,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

const CONTRACT = studentMaterialsListGet;
const BODY = CONTRACT.responses.find((response) => response.status === 200)!.body!;

export type StudentMaterialsReader = (token: string) => Promise<StudentMaterialsRead>;

export function createStudentMaterialsRoute(read: StudentMaterialsReader): Route {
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
          const body = { courses: answer.courses };
          if (Value.Check(BODY, body)) return sendJson(response, 200, body);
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
export function createStudentMaterialsRouteFor(main: { withActor: WithActor }): Route {
  return createStudentMaterialsRoute((token) => readStudentMaterials(main.withActor, token));
}
