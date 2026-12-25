// GET /api/v1/works/{documentId}/page-shape (work.page-shape.get, REPRO-OBLIK-LISTA, Ductus#2083):
// the page the DOCX of one version has, for the sheet of the replay. app.work_export_rules_state
// decides access exactly as the exports do and answers one not_found for every refusal (C-23);
// only then are the rules read, by the reader of the exports. Neither read gives a text nor writes
// an access log. A read that fails is 503 and reported, never the usual page.
import { isWorkId, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createWorkExportFormatReader,
  createWorkExportRulesStateReader,
  type WorkExportFormatReader,
  type WorkExportRulesStateReader,
} from "../../database/index.ts";
import { pageShapeOf } from "../../downloads/index.ts";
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
  const found = ROUTES.find((route) => route.id === "work.page-shape.get");
  if (found === undefined) throw new Error("no contract work.page-shape.get");
  return found;
})();

export function createWorkPageShapeRoute(
  readState: WorkExportRulesStateReader,
  readFormat: WorkExportFormatReader,
): Route {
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
        const state = await readState(token, documentId, asked.revision);
        if (state === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (state === "not_found") return sendProblem(response, 404, "not_found");
        if (state === "not_recorded") return sendJson(response, 200, { page: null });
        const formatOf = await readFormat(token, documentId, asked.revision);
        const { faculty } = await formatOf("saved");
        return sendJson(response, 200, { page: faculty === null ? null : pageShapeOf(faculty) });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The route over main's application withActor. */
export function createWorkPageShapeRouteFor(main: Pick<Databases["main"], "withActor">): Route {
  return createWorkPageShapeRoute(
    createWorkExportRulesStateReader(main.withActor),
    createWorkExportFormatReader(main.withActor),
  );
}
