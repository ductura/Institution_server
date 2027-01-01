// GET /api/v1/student/works/{documentId}/evidence-export
// (student.evidence-export.get, NF-S-EVID-IZVOZ-SRV; PRODUCT §6 Student 11):
// the student's own evidence up to the last confirmed revision, at any time,
// as a deterministic ZIP in the form of the portable record. The HTTP edge
// only: same-origin fetch (403), a live session cookie (401), the document id
// (another's, an unknown and a malformed one are the same 404, C-23; a
// teacher of the work is not its owner and gets the same 404), then
// server/database/evidence-export for the record under the session's RLS and
// server/evidence/evidence-export for the checked files, zipped here. A throw
// is 503 and reported; an export the builder could not vouch for is 503 with
// one line naming its closed reason, never a value of it.
import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";

import { messagesHr } from "../../../locales/index.ts";
import { API_VERSION, ROUTES } from "../../contracts/index.ts";
import {
  createEvidenceCommitHistory,
  createEventDisputes,
  createEventExplanations,
  createEvidenceExportReader,
  createSubmittedUnderReader,
} from "../../database/index.ts";
import { writeZip } from "../../downloads/index.ts";
import {
  EVIDENCE_EXPORT_FILENAME,
  readEvidenceExport,
  type EvidenceExportDeps,
} from "../../evidence/index.ts";
import type { InstitutionEvidencePayloadReader } from "../../external/storage/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  reportServerError,
  requestIdOf,
  sendProblem,
  type Databases,
  type Route,
} from "../index.ts";

const CONTRACT = (() => {
  const found = ROUTES.find((route) => route.id === "student.evidence-export.get");
  if (found === undefined) throw new Error("no contract student.evidence-export.get");
  return found;
})();

const DOCUMENT_ID_MAX = 256;
const CONTROL = /\p{Cc}/u;

/** One line on stderr: a closed reason code and the request id, never an id or content. */
function unavailable(response: ServerResponse, reason: string): void {
  try {
    console.error(
      JSON.stringify({
        event: "evidence_export_unavailable",
        reason,
        requestId: requestIdOf(response),
      }),
    );
  } catch {
    // A broken stderr must not turn the 503 into a crash.
  }
}

export function createEvidenceExportRoute(deps: EvidenceExportDeps): Route {
  return {
    contract: CONTRACT,
    async handle(request, response, params) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const documentId = params?.documentId ?? "";
      if (
        documentId.length === 0 ||
        documentId.length > DOCUMENT_ID_MAX ||
        CONTROL.test(documentId) ||
        documentId !== documentId.trim()
      ) {
        return sendProblem(response, 404, "not_found");
      }
      try {
        const result = await readEvidenceExport(deps, token, documentId);
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "not_found") return sendProblem(response, 404, "not_found");
        if (result.status === "unavailable") {
          unavailable(response, result.reason);
          return sendProblem(response, 503, "unavailable");
        }
        const zip = writeZip(result.files);
        response.writeHead(200, {
          "content-type": "application/zip",
          "content-disposition": `attachment; filename="${EVIDENCE_EXPORT_FILENAME}"`,
          "cache-control": "private, no-store",
          "content-length": String(zip.byteLength),
          "x-content-type-options": "nosniff",
          "x-content-sha256": createHash("sha256").update(zip).digest("hex"),
        });
        response.end(Buffer.from(zip));
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The route over main's application withActor and the storage of every institution. */
export function createEvidenceExportRouteFor(
  main: Pick<Databases["main"], "withActor">,
  storage: { readonly payloads: InstitutionEvidencePayloadReader },
  serverVersion: string,
): Route {
  const history = createEvidenceCommitHistory(main.withActor);
  const explanations = createEventExplanations(main.withActor);
  const disputes = createEventDisputes(main.withActor);
  return createEvidenceExportRoute({
    read: createEvidenceExportReader(main.withActor),
    documentAt: (token, documentId, hash) => history.documentAt(token, documentId, hash),
    notes: (token, documentId) => explanations.listForWork(token, documentId),
    disputes: (token, documentId) => disputes.listForWork(token, documentId),
    submittedUnder: createSubmittedUnderReader(main.withActor),
    payloads: storage.payloads,
    notice: { ...messagesHr.evidenceExport, serverVersion, apiVersion: API_VERSION },
  });
}

/**
 * NF-S-IZVOZ-SVE-SRV: the notice file (procitaj-me.txt) of a person's package of
 * all their works, built by the worker: the catalogue's paragraphs, one blank line apart.
 */
export function ownWorksExportNotice(): string {
  const { contents, notIncluded, signatures, check } = messagesHr.ownWorksExport.notice;
  return [contents, notIncluded, signatures, check].join("\n\n");
}

/**
 * NF-PORTFELJ: the words of the student's process portfolio (procitaj-me.txt,
 * europass.json, dodatak-diplomi.txt), from the catalogue's evidenceExport section.
 */
export function processPortfolioLabels() {
  return messagesHr.evidenceExport.portfolio;
}

/** OC-83: the words of the record of a published grade, from the same catalogue section. */
export function gradeRecordLabels() {
  return messagesHr.evidenceExport.gradeRecord;
}
