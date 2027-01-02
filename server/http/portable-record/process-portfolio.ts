// POST /api/v1/student/process-portfolio (student.process-portfolio.post,
// NF-PORTFELJ, Daniel 8. 12. 2026.): the student's process portfolio across
// the whole study, from the works the student names. The HTTP edge only: the
// shared origin layer guards the POST; then a live session cookie (401), a
// JSON body of the contract's form (415, 400, 422), then
// server/database/portable-record for every named work under the session
// (a work that is not the caller's, unknown, or without a confirmed submission
// makes the whole answer 404, C-23), server/downloads/portable-record for each
// checked record, and server/domain/export-snapshot for the manifest and the
// readable files, zipped here. Nothing is stored: the ZIP exists only in this
// answer. A throw is 503 and reported; a record the port or the builder could
// not vouch for is 503 with one line naming its closed reason, never a value.
import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import type { PortfolioReader } from "../../database/index.ts";
import {
  buildPortableRecord,
  buildProcessPortfolioFiles,
  PENDING_DAILY_ROOT,
  PROCESS_PORTFOLIO_FILENAME,
  writeZip,
  type PortableDailyRootSource,
  type PortfolioEntry,
  type PortfolioLabels,
} from "../../downloads/index.ts";

import {
  additionsForRecord,
  INSTITUTION_BODY_TIMEOUT_MS,
  readInstitutionJson,
  reportServerError,
  requestIdOf,
  sendProblem,
  type Route,
  type SubmissionConfirmationCode,
  type SubmissionElementsReader,
  type SubmissionTitlesReader,
} from "../index.ts";

const CONTRACT = (() => {
  const found = ROUTES.find((route) => route.id === "student.process-portfolio.post");
  if (found === undefined) throw new Error("no contract student.process-portfolio.post");
  return found;
})();
const INPUT = CONTRACT.request.body!;

/** One line on stderr: a closed reason code and the request id, never an id or content. */
function unavailable(response: ServerResponse, reason: string): void {
  try {
    console.error(
      JSON.stringify({
        event: "process_portfolio_unavailable",
        reason,
        requestId: requestIdOf(response),
      }),
    );
  } catch {
    // A broken stderr must not turn the 503 into a crash.
  }
}

export type ProcessPortfolioRouteDeps = {
  readonly read: PortfolioReader;
  /** The signed root of the day of a receipt; pending until SRV-1311's store and reader exist. */
  readonly dailyRoot: PortableDailyRootSource;
  /** APP_ORIGIN, for the QR of each receipt PDF; null answers 503. */
  readonly origin: string | null;
  /** The bound confirmation code of a submission, under the same session (Dizajn 1.1). */
  readonly code: SubmissionConfirmationCode;
  /** TEH-54: what the submission was made of, for the pages after the receipt. */
  readonly elements: SubmissionElementsReader;
  /** The titles the submission went in under, printed on its receipt. */
  readonly titles: SubmissionTitlesReader;
  /** The words of the receipt PDF and of the portfolio, from the catalogue (index.ts gives them). */
  readonly labels: {
    readonly receiptPdf: Parameters<typeof buildPortableRecord>[0]["labels"];
    readonly portfolio: PortfolioLabels;
  };
  /** For tests: a shorter body deadline. */
  readonly timeoutMs?: number;
};

/** The receipt fields the portfolio states; the builder verified the payload as receipt V2. */
type ReceiptFacts = Pick<
  PortfolioEntry,
  "submittedAt" | "signedAt" | "afterDeadline" | "evidenceRecord" | "artifactSha256"
>;
function receiptFactsOf(payload: string): ReceiptFacts {
  const { requestedAt, signedAt, afterDeadline, evidenceRecord, artifactSha256 } = JSON.parse(
    payload,
  ) as Omit<ReceiptFacts, "submittedAt"> & { requestedAt: string };
  return { submittedAt: requestedAt, signedAt, afterDeadline, evidenceRecord, artifactSha256 };
}

export function createProcessPortfolioRoute(deps: ProcessPortfolioRouteDeps): Route {
  const timeoutMs = deps.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  return {
    contract: CONTRACT,
    async handle(request, response) {
      const input = await readInstitutionJson(
        request,
        response,
        [],
        CONTRACT.request.maxBodyBytes!,
        timeoutMs,
      );
      if (input === null) return;
      if (!Value.Check(INPUT, input.value)) return sendProblem(response, 422, "invalid_input");
      const { assignmentIds } = input.value as { assignmentIds: string[] };
      if (deps.origin === null) {
        unavailable(response, "origin_missing");
        return sendProblem(response, 503, "unavailable");
      }
      try {
        const read = await deps.read(input.token, assignmentIds);
        if (read.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (read.status === "not_found") return sendProblem(response, 404, "not_found");
        if (read.status === "invalid") return sendProblem(response, 422, "invalid_input");
        if (read.status === "unavailable") {
          unavailable(response, read.reason);
          return sendProblem(response, 503, "unavailable");
        }
        const entries: PortfolioEntry[] = [];
        for (const item of read.items) {
          const confirmation = await additionsForRecord(
            deps,
            input.token,
            item.submissionId,
            item.record.receiptPayload,
            response,
            CONTRACT.id,
          );
          if (confirmation === null) return;
          const built = await buildPortableRecord({
            submissionId: item.submissionId,
            source: item.record,
            dailyRoot: deps.dailyRoot,
            origin: deps.origin,
            labels: deps.labels.receiptPdf,
            confirmationCode: confirmation.code,
            elements: confirmation.elements,
            titles: confirmation.titles,
          });
          if (built.status === "refused") {
            unavailable(response, built.reason);
            return sendProblem(response, 503, "unavailable");
          }
          entries.push({
            courseName: item.courseName,
            academicYear: item.academicYear,
            assignmentTitle: item.assignmentTitle,
            workKind: item.workKind,
            submissionId: item.submissionId,
            ...receiptFactsOf(item.record.receiptPayload),
            receiptDigestSha256: item.record.payloadDigestSha256,
            record: built.bytes,
          });
        }
        const zip = writeZip(buildProcessPortfolioFiles(entries, deps.labels.portfolio));
        response.writeHead(200, {
          "content-type": "application/zip",
          "content-disposition": `attachment; filename="${PROCESS_PORTFOLIO_FILENAME}"`,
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
