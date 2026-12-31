// GET /api/v1/works/{documentId}/citation-style (work.citation-style.get, FAK-4-SRV): the citation
// style of a work from its faculty. The database decides access and answers one not_found for every
// refusal (C-23). It reads no text and writes no access log. A read that fails is 503 and reported,
// never a work without a style.
import { Value } from "@sinclair/typebox/value";

import { isWorkId, ROUTES, WorkCitationStyle, workIdFromPath } from "../../contracts/index.ts";
import { createWorkFacultyStyleReader, type WorkFacultyStyleReader } from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Databases,
  type Route,
} from "../index.ts";

const CONTRACT = (() => {
  const found = ROUTES.find((route) => route.id === "work.citation-style.get");
  if (found === undefined) throw new Error("no contract work.citation-style.get");
  return found;
})();

export function createWorkCitationStyleRoute(read: WorkFacultyStyleReader): Route {
  return {
    contract: CONTRACT,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const documentId = workIdFromPath(params?.documentId ?? "");
      if (documentId === null || !isWorkId(documentId))
        return sendProblem(response, 404, "not_found");
      try {
        const style = await read(token, documentId);
        if (style === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (style === "not_found") return sendProblem(response, 404, "not_found");
        if (!Value.Check(WorkCitationStyle, style)) throw new Error("work citation style: answer");
        return sendJson(response, 200, style);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The route over main's application withActor. */
export function createWorkCitationStyleRouteFor(main: Pick<Databases["main"], "withActor">): Route {
  return createWorkCitationStyleRoute(createWorkFacultyStyleReader(main.withActor));
}
