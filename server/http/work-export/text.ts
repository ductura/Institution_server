// GET /api/v1/works/{documentId}/export/text (work.export-text.get, LEKTA-IZVOZ-VERZIJE,
// DAN-1677): the exact saved text of one version of a work, for its owner and the teacher of
// its assignment. The HTTP edge only, as work.export.get (index.ts): a live session cookie
// (401), the work id decoded once by workIdFromPath (one that is not a work id is the same 404
// as another's work, C-23), the closed query (an optional revision as versionId; anything else
// is 422), then server/database/work-export for the text of the version. No rule of the faculty
// is read, so a version whose rules were not recorded still has its text. A throw is 503 and
// reported; a row the port could not vouch for is 503 with one line naming its closed reason.
import type { ServerResponse } from "node:http";

import { isWorkId, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import { createWorkExportReader, type WorkExportReader } from "../../database/index.ts";
import { renderWorkText } from "../../downloads/index.ts";
import { merlinHr } from "../../../locales/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  reportServerError,
  requestIdOf,
  sendProblem,
  type Databases,
  type Route,
} from "../index.ts";

const CONTRACT = (() => {
  const found = ROUTES.find((route) => route.id === "work.export-text.get");
  if (found === undefined) throw new Error("no contract work.export-text.get");
  return found;
})();

const REVISION = /^[1-9][0-9]{0,15}$/;

/** One line on stderr: a closed reason code and the request id, never an id or work content. */
function unavailable(response: ServerResponse, reason: string): void {
  try {
    console.error(
      JSON.stringify({
        event: "work_export_text_unavailable",
        reason,
        requestId: requestIdOf(response),
      }),
    );
  } catch {
    // A broken stderr must not turn the 503 into a crash.
  }
}

export type Asked = { readonly revision: number | null } | "invalid";

/** The closed query: only versionId, a revision, once. */
export function askedOf(url: string | undefined): Asked {
  const query = new URLSearchParams((url ?? "").split("?").slice(1).join("?"));
  if ([...query.keys()].some((key) => key !== "versionId")) return "invalid";
  if (query.getAll("versionId").length > 1) return "invalid";
  const version = query.get("versionId");
  if (version === null) return { revision: null };
  return REVISION.test(version) && Number.isSafeInteger(Number(version))
    ? { revision: Number(version) }
    : "invalid";
}

export function createWorkExportTextRoute(read: WorkExportReader): Route {
  return {
    contract: CONTRACT,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const documentId = workIdFromPath(params?.documentId ?? "");
      if (documentId === null || !isWorkId(documentId)) {
        return sendProblem(response, 404, "not_found");
      }
      const asked = askedOf(request.url);
      if (asked === "invalid") return sendProblem(response, 422, "invalid_input");
      try {
        const source = await read(token, documentId, asked.revision);
        if (source.status !== "found") {
          if (source.status === "unauthenticated")
            return sendProblem(response, 401, "unauthorized");
          if (source.status === "not_found") return sendProblem(response, 404, "not_found");
          if (source.status === "invalid_input") return sendProblem(response, 422, "invalid_input");
          unavailable(response, source.reason);
          return sendProblem(response, 503, "unavailable");
        }
        const { bytes, textSha256 } = renderWorkText(
          source.body,
          merlinHr.exportLabels,
          merlinHr.savedText,
        );
        response.writeHead(200, {
          "content-type": "application/zip",
          "content-length": String(bytes.byteLength),
          "content-disposition": 'attachment; filename="rad-tekst.zip"',
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
          "x-text-sha256": textSha256,
        });
        response.end(Buffer.from(bytes));
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The route over main's application withActor. */
export function createWorkExportTextRouteFor(main: Pick<Databases["main"], "withActor">): Route {
  return createWorkExportTextRoute(createWorkExportReader(main.withActor));
}
