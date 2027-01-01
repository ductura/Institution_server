// GET /api/v1/student/works/{documentId}/grade-record (student.grade-record.get, OC-83): the
// record of the published grade of the student's own work as a deterministic ZIP, readable
// without Ductura. The HTTP edge only: same-origin fetch (403), a live session cookie (401), the
// document id (another's, an unknown and a malformed one, one without a published grade and a
// teacher of the work are the same 404, C-23), then server/database/portable-record for the rows
// under the session and the domain's builder for the files, zipped here. What the builder cannot
// vouch for is 503 with one line naming its closed reason, never a value of it.
import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";

import { ROUTES } from "../../contracts/index.ts";
import { createGradeRecordReader, type GradeRecordReader } from "../../database/index.ts";
import {
  buildGradeRecordFiles,
  GRADE_RECORD_FILENAME,
  writeZip,
  type GradeRecordLabels,
} from "../../downloads/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  reportServerError,
  requestIdOf,
  sendProblem,
  type Databases,
  type Route,
} from "../index.ts";

import { gradeRecordLabels } from "./evidence-export.ts";

const CONTRACT = (() => {
  const found = ROUTES.find((route) => route.id === "student.grade-record.get");
  if (found === undefined) throw new Error("no contract student.grade-record.get");
  return found;
})();

const DOCUMENT_ID_MAX = 256;
const CONTROL = /\p{Cc}/u;

/** One line on stderr: a closed reason code and the request id, never an id or content. */
function unavailable(response: ServerResponse, reason: string): void {
  try {
    console.error(
      JSON.stringify({
        event: "grade_record_unavailable",
        reason,
        requestId: requestIdOf(response),
      }),
    );
  } catch {
    // A broken stderr must not turn the 503 into a crash.
  }
}

export function createGradeRecordRoute(deps: {
  readonly read: GradeRecordReader;
  readonly labels: GradeRecordLabels;
}): Route {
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
        const read = await deps.read(token, documentId);
        if (read.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (read.status === "not_found") return sendProblem(response, 404, "not_found");
        const built =
          read.status === "found" ? buildGradeRecordFiles(read.record, deps.labels) : read;
        if (built.status !== "built") {
          unavailable(response, built.reason);
          return sendProblem(response, 503, "unavailable");
        }
        const zip = writeZip(built.files);
        response.writeHead(200, {
          "content-type": "application/zip",
          "content-disposition": `attachment; filename="${GRADE_RECORD_FILENAME}"`,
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

/** The route over main's application withActor. */
export const createGradeRecordRouteFor = (main: Pick<Databases["main"], "withActor">): Route =>
  createGradeRecordRoute({
    read: createGradeRecordReader(main.withActor),
    labels: gradeRecordLabels(),
  });
