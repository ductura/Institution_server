// GET /api/v1/works/{documentId}/export/odt (work.export-odt.get, IZVOZ-ODT-SRV):
// the ODT of one saved version of a work, for its owner and the teacher of its
// assignment. The HTTP edge only, as work.export.get (index.ts): a live session
// cookie (401), the work id decoded once by workIdFromPath (one that is not a
// work id is the same 404 as another's work, C-23), the closed query (an
// optional revision as versionId; anything else is 422), then
// server/database/work-export for the text of the version. The text is frozen as
// the same export snapshot as the DOCX and the bytes are written from it only, so
// the same version gives the same bytes and the same X-Export-Snapshot-Sha256.
// A throw is 503 and reported; a row the port could not vouch for is 503 with
// one line naming its closed reason.
import type { ServerResponse } from "node:http";

import { isWorkId, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createWorkExportFormatReader,
  createWorkExportReader,
  createWorkFileNameReader,
  type WorkFileNameReader,
  type WorkExportFormatReader,
  type WorkExportReader,
} from "../../database/index.ts";
import {
  ODT_TYPE,
  pageSetupOf,
  renderWorkOdt,
  styledCitations,
  type CaptionListKind,
} from "../../downloads/index.ts";
import { merlinHr } from "../../../locales/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import { dispositionOf } from "./disposition.ts";

import {
  reportServerError,
  requestIdOf,
  sendProblem,
  type Databases,
  type Route,
} from "../index.ts";

const CONTRACT = (() => {
  const found = ROUTES.find((route) => route.id === "work.export-odt.get");
  if (found === undefined) throw new Error("no contract work.export-odt.get");
  return found;
})();

const REVISION = /^[1-9][0-9]{0,15}$/;

/** One line on stderr: a closed reason code and the request id, never an id or work content. */
function unavailable(response: ServerResponse, reason: string): void {
  try {
    console.error(
      JSON.stringify({
        event: "work_export_odt_unavailable",
        reason,
        requestId: requestIdOf(response),
      }),
    );
  } catch {
    // A broken stderr must not turn the 503 into a crash.
  }
}

type Asked =
  { readonly revision: number | null; readonly lists?: readonly CaptionListKind[] } | "invalid";

/** The closed query: only versionId, a revision, once. */
function askedOf(url: string | undefined): Asked {
  const query = new URLSearchParams((url ?? "").split("?").slice(1).join("?"));
  if ([...query.keys()].some((key) => key !== "versionId")) return "invalid";
  if (query.getAll("versionId").length > 1) return "invalid";
  const version = query.get("versionId");
  if (version === null) return { revision: null };
  return REVISION.test(version) && Number.isSafeInteger(Number(version))
    ? { revision: Number(version) }
    : "invalid";
}

export function createWorkExportOdtRoute(
  read: WorkExportReader,
  format: WorkExportFormatReader,
  contract: Route["contract"] = CONTRACT,
  asks: (url: string | undefined) => Asked = askedOf,
  fileName?: WorkFileNameReader,
): Route {
  return {
    contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const documentId = workIdFromPath(params?.documentId ?? "");
      if (documentId === null || !isWorkId(documentId)) {
        return sendProblem(response, 404, "not_found");
      }
      const asked = asks(request.url);
      if (asked === "invalid") return sendProblem(response, 422, "invalid_input");
      try {
        // The submission the export follows is noted before the text and checked after it.
        const formatOf = await format(token, documentId, asked.revision);
        const source = await read(token, documentId, asked.revision);
        if (source.status !== "found") {
          if (source.status === "unauthenticated")
            return sendProblem(response, 401, "unauthorized");
          if (source.status === "not_found") return sendProblem(response, 404, "not_found");
          if (source.status === "invalid_input") return sendProblem(response, 422, "invalid_input");
          unavailable(response, source.reason);
          return sendProblem(response, 503, "unavailable");
        }
        // ED-PAPIR-WORD-SRV: the faculty's page, read after the text as for the DOCX.
        const { faculty, citationStyle, citationSpec, printVersion, fields, dateHidden } =
          await formatOf(source.kind);
        const pageSetup = pageSetupOf(faculty, "general", printVersion);
        const odt = renderWorkOdt({
          body: source.body,
          revision: source.revision,
          savedAt: source.savedAt,
          dateHidden,
          ...(asked.lists && { lists: asked.lists }),
          labels: merlinHr.exportLabels,
          pageSetup,
          citations: styledCitations(citationStyle, undefined, citationSpec),
          fields,
        });
        if (odt.status === "unreadable") {
          unavailable(response, odt.reason);
          return sendProblem(response, 503, "unavailable");
        }
        response.writeHead(200, {
          "content-type": ODT_TYPE,
          "content-length": String(odt.bytes.byteLength),
          "content-disposition": await dispositionOf(
            fileName,
            {
              token,
              documentId,
              fields,
              words: merlinHr.fileWorkTypes,
              requestId: requestIdOf(response),
              route: contract.id,
            },
            "odt",
          ),
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
          "x-export-snapshot-sha256": odt.snapshotSha256,
        });
        response.end(Buffer.from(odt.bytes));
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The route over main's application withActor. */
export function createWorkExportOdtRouteFor(main: Pick<Databases["main"], "withActor">): Route {
  return createWorkExportOdtRoute(
    createWorkExportReader(main.withActor),
    createWorkExportFormatReader(main.withActor),
    undefined,
    undefined,
    createWorkFileNameReader(main.withActor),
  );
}
