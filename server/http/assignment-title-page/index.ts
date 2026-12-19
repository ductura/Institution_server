// ED-POCETNI-PAPIR-SRV: the HTTP edge of the title page of the student's own work. Who may is
// the database's (the student of the course, or of the running mentorship); the caller comes
// from the session, the assignment from the path. A malformed, foreign or unknown id is the same
// 404 (C-23); a query is 422; an answer outside the contract, or a throw, is 503 and the throw
// is reported.
import { Value } from "@sinclair/typebox/value";

import { studentAssignmentTitlePageGet } from "../../contracts/index.ts";
import { createAssignmentTitlePage, type WithActor } from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import {
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function createAssignmentTitlePageRoutesFor(main: { withActor: WithActor }): Route[] {
  const store = createAssignmentTitlePage(main.withActor);
  const contract = studentAssignmentTitlePageGet;
  const success = contract.responses[0];
  return [
    {
      contract,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const target = request.url ?? "";
        const queryAt = target.indexOf("?");
        if (queryAt >= 0 && new URLSearchParams(target.slice(queryAt + 1)).size > 0) {
          return sendProblem(response, 422, "invalid_input");
        }
        const assignmentId = params?.assignmentId ?? "";
        if (!UUID.test(assignmentId)) return sendProblem(response, 404, "not_found");
        try {
          const result = await store.read(token, assignmentId.toLowerCase());
          switch (result.status) {
            case "unauthorized":
              return sendProblem(response, 401, "unauthorized");
            case "invalid_input":
              return sendProblem(response, 422, "invalid_input");
            case "not_found":
              return sendProblem(response, 404, "not_found");
            case "found":
              break;
          }
          if (!Value.Check(success.body, result.page)) {
            reportServerError(
              "route",
              new Error("answer outside the contract"),
              requestIdOf(response),
              contract.id,
            );
            return sendProblem(response, 503, "unavailable");
          }
          return sendJson(response, 200, result.page);
        } catch (error) {
          reportServerError("route", error, requestIdOf(response), contract.id);
          return sendProblem(response, 503, "unavailable");
        }
      },
    },
  ];
}
