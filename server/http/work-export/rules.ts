// GET /api/v1/works/{documentId}/export/rules (work.export-rules.get, LEKTA-IZVOZ-VERZIJE,
// DAN-1677): whether the rules an export of one version follows are known, for the readers of
// work.export.get. The HTTP edge only, as work.export-text.get (text.ts): a live session cookie
// (401), the work id decoded once by workIdFromPath (404, C-23), the closed query (422), then
// server/database/work-export. A read that fails is 503 and reported, never an answer. The
// exports do not trust this answer: they decide for themselves.
import { isWorkId, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createWorkExportRulesStateReader,
  type WorkExportRulesStateReader,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Databases,
  type Route,
} from "../index.ts";
import { askedOf } from "./text.ts";

const CONTRACT = (() => {
  const found = ROUTES.find((route) => route.id === "work.export-rules.get");
  if (found === undefined) throw new Error("no contract work.export-rules.get");
  return found;
})();

export function createWorkExportRulesRoute(read: WorkExportRulesStateReader): Route {
  return {
    contract: CONTRACT,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const documentId = workIdFromPath(params?.documentId ?? "");
      if (documentId === null || !isWorkId(documentId))
        return sendProblem(response, 404, "not_found");
      const asked = askedOf(request.url);
      if (asked === "invalid") return sendProblem(response, 422, "invalid_input");
      try {
        const rules = await read(token, documentId, asked.revision);
        if (rules === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (rules === "not_found") return sendProblem(response, 404, "not_found");
        return sendJson(response, 200, { rules });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The route over main's application withActor. */
export function createWorkExportRulesRouteFor(main: Pick<Databases["main"], "withActor">): Route {
  return createWorkExportRulesRoute(createWorkExportRulesStateReader(main.withActor));
}
