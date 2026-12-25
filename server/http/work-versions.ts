// GET /api/v1/works/{documentId}/versions (work.versions.get, SRV-9A,
// Ductus#2028): one page of the versions of a work, the same for its owner
// and the teacher of its assignment. The HTTP edge only, as
// student-access-log.ts: a live session cookie (401), the work id decoded once
// by workIdFromPath (one that is not a work id is the same 404 as another's
// work, C-23), then server/evidence/versions for the closed query, the page
// and its outcomes. A throw is 503 and reported; a page the port could not
// vouch for is 503 with one line naming its closed reason, never content.
// work.versions-second.get (/versions-v2, ARH-S8c) is the same page with a form
// for a submission whose minute and lateness are left out.
import type { ServerResponse } from "node:http";

import { isWorkId, ROUTES, workIdFromPath } from "../contracts/index.ts";
import { createWorkVersionsReader, type WorkVersionsReader } from "../database/index.ts";
import { answerWorkVersions, answerWorkVersionsSecond } from "../evidence/index.ts";
import { liveSessionTokenFromCookie } from "../session/index.ts";

import type { Databases } from "./databases.ts";
import { reportServerError } from "./error-catalog.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { type Route, sendJson } from "./router.ts";
import { shownState } from "./shown-state/index.ts";

function contractOf(id: "work.versions.get" | "work.versions-second.get") {
  const found = ROUTES.find((route) => route.id === id);
  if (found === undefined) throw new Error(`no contract ${id}`);
  return found;
}
const FIRST = { contract: contractOf("work.versions.get"), answer: answerWorkVersions };
const SECOND = {
  contract: contractOf("work.versions-second.get"),
  answer: answerWorkVersionsSecond,
};

/** One line on stderr: a closed reason code and the request id, never an id or work content. */
function unavailable(response: ServerResponse, reason: string): void {
  try {
    console.error(
      JSON.stringify({
        event: "work_versions_unavailable",
        reason,
        requestId: requestIdOf(response),
      }),
    );
  } catch {
    // A broken stderr must not turn the 503 into a crash.
  }
}

export const createWorkVersionsRoute = (read: WorkVersionsReader): Route => routeOf(FIRST, read);
export const createWorkVersionsSecondRoute = (read: WorkVersionsReader): Route =>
  routeOf(SECOND, read);

function routeOf({ contract, answer }: typeof FIRST | typeof SECOND, read: WorkVersionsReader) {
  return {
    contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const documentId = workIdFromPath(params?.documentId ?? "");
      if (documentId === null || !isWorkId(documentId)) {
        return sendProblem(response, 404, "not_found");
      }
      const query = new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"));
      try {
        // An optional first-page check, off the live channel. Never echo the
        // hash or add fields to the versions body. A legacy server omits the header.
        const fields = request.headersDistinct["ductus-shown-state"];
        const snapshot = query.has("beforeRevision") ? undefined : shownState(fields);
        const result = await answer(read, token, documentId, query, snapshot);
        if (result.status === 200) {
          if (snapshot) {
            response.setHeader("ductus-comment-state", "1");
            response.setHeader("ductus-shown-revision", String(result.shownRevision ?? "unknown"));
          }
          return sendJson(response, 200, result.body);
        }
        if (result.status === 503) unavailable(response, result.reason);
        return sendProblem(response, result.status, result.code);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  } satisfies Route;
}

/** The route over main's application withActor. */
export function createWorkVersionsRouteFor(main: Pick<Databases["main"], "withActor">): Route {
  return createWorkVersionsRoute(createWorkVersionsReader(main.withActor));
}

/** The second version of the route over main's application withActor. */
export function createWorkVersionsSecondRouteFor(
  main: Pick<Databases["main"], "withActor">,
): Route {
  return createWorkVersionsSecondRoute(createWorkVersionsReader(main.withActor));
}
