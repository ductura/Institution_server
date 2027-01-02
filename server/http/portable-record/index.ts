// GET /api/v1/student/submissions/{submissionId}/portable-record
// (student.portable-record.get, SRV-1312, plan M7.10): the portable record of
// the caller's own submission as a deterministic ZIP. The HTTP edge only:
// same-origin fetch (403), a live session cookie (401), the submission id
// (another's, an unknown and a malformed one are the same 404, C-23), then
// server/database/portable-record for the receipt, the submitted text and
// the key, and server/downloads/portable-record for the checked ZIP. The PDF
// QR needs the configured origin (APP_ORIGIN); without it the route is 503. A
// throw is 503 and reported; a record the port or the builder could not vouch
// for is 503 with one line naming its closed reason, never a value of it.
import type { ServerResponse } from "node:http";

import { receiptPdfHr } from "../../../locales/index.ts";
import { ROUTES } from "../../contracts/index.ts";
import {
  createPortableRecordReader,
  createPortfolioReader,
  type PortableRecordReader,
} from "../../database/index.ts";
import {
  buildPortableRecord,
  PENDING_DAILY_ROOT,
  PORTABLE_RECORD_FILENAME,
  type PortableDailyRootSource,
  type PortableListSigner,
} from "../../downloads/index.ts";
import type { SigningKeyProvider } from "../../external/keys/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  additionsForRecord,
  createReceiptAdditionsFor,
  reportServerError,
  requestIdOf,
  sendProblem,
  type Databases,
  type Route,
  type SubmissionConfirmationCode,
  type SubmissionElementsReader,
  type SubmissionTitlesReader,
} from "../index.ts";

function contractOf(id: string): Route["contract"] {
  const found = ROUTES.find((route) => route.id === id);
  if (found === undefined) throw new Error(`no contract ${id}`);
  return found;
}

const CONTRACT = contractOf("student.portable-record.get");
/** R-25: the same record with a signed list of files (format v2), on its own path. */
const SIGNED_CONTRACT = contractOf("student.portable-record-second.get");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** One line on stderr: a closed reason code and the request id, never an id or content. */
function unavailable(response: ServerResponse, reason: string): void {
  try {
    console.error(
      JSON.stringify({
        event: "portable_record_unavailable",
        reason,
        requestId: requestIdOf(response),
      }),
    );
  } catch {
    // A broken stderr must not turn the 503 into a crash.
  }
}

export type PortableRecordRouteDeps = {
  readonly read: PortableRecordReader;
  /** The signed root of the day of a receipt; pending until SRV-1311's store and reader exist. */
  readonly dailyRoot: PortableDailyRootSource;
  /** APP_ORIGIN, for the QR of the receipt PDF; null answers 503. */
  readonly origin: string | null;
  /** The bound confirmation code of the submission, under the same session; none if not live (Dizajn 1.1). */
  readonly code: SubmissionConfirmationCode;
  /** TEH-54: what the submission was made of, for the pages after the receipt. */
  readonly elements: SubmissionElementsReader;
  /** The titles the submission went in under, printed on its receipt. */
  readonly titles: SubmissionTitlesReader;
  /** R-25: with a signer the route is student.portable-record-second.get and its list is signed. */
  readonly signList?: PortableListSigner;
};

export function createPortableRecordRoute(deps: PortableRecordRouteDeps): Route {
  const contract = deps.signList === undefined ? CONTRACT : SIGNED_CONTRACT;
  return {
    contract,
    async handle(request, response, params) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const submissionId = params?.submissionId?.toLowerCase() ?? "";
      if (!UUID.test(submissionId)) return sendProblem(response, 404, "not_found");
      if (deps.origin === null) {
        unavailable(response, "origin_missing");
        return sendProblem(response, 503, "unavailable");
      }
      try {
        const read = await deps.read(token, submissionId);
        if (read.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (read.status === "not_found") return sendProblem(response, 404, "not_found");
        if (read.status === "unavailable") {
          unavailable(response, read.reason);
          return sendProblem(response, 503, "unavailable");
        }
        const confirmation = await additionsForRecord(
          deps,
          token,
          submissionId,
          read.rows.receiptPayload,
          response,
          contract.id,
        );
        if (confirmation === null) return;
        const built = await buildPortableRecord({
          submissionId,
          source: read.rows,
          dailyRoot: deps.dailyRoot,
          origin: deps.origin,
          labels: receiptPdfHr,
          confirmationCode: confirmation.code,
          elements: confirmation.elements,
          titles: confirmation.titles,
          ...(deps.signList === undefined ? {} : { signList: deps.signList }),
        });
        if (built.status === "refused") {
          unavailable(response, built.reason);
          return sendProblem(response, 503, "unavailable");
        }
        response.writeHead(200, {
          "content-type": "application/zip",
          "content-disposition": `attachment; filename="${PORTABLE_RECORD_FILENAME}"`,
          "cache-control": "private, no-store",
          "content-length": String(built.bytes.byteLength),
          "x-content-type-options": "nosniff",
          "x-content-sha256": built.sha256,
        });
        response.end(Buffer.from(built.bytes));
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The route over main's application withActor; daily roots stay pending until they are stored. */
export function createPortableRecordRouteFor(
  main: Pick<Databases["main"], "withActor">,
  origin: string | null,
): Route {
  return createPortableRecordRoute({
    read: createPortableRecordReader(main.withActor),
    dailyRoot: PENDING_DAILY_ROOT,
    origin,
    ...createReceiptAdditionsFor(main.withActor),
  });
}

/** The process's signer as the signer of a list; a key that is not reachable signs nothing. */
export function listSignerOf(
  signer: Pick<SigningKeyProvider, "sign" | "publicVerificationKey">,
): PortableListSigner {
  return async (input) => {
    try {
      const signature = await signer.sign(input);
      if (!signature.ok) return null;
      const key = await signer.publicVerificationKey();
      return key.ok ? { key: key.value, signature: signature.value } : null;
    } catch {
      return null;
    }
  };
}

/** R-25: the route of the record with a signed list, over the same reads and the process's signer. */
export function createSignedPortableRecordRouteFor(
  main: Pick<Databases["main"], "withActor">,
  origin: string | null,
  signer: Pick<SigningKeyProvider, "sign" | "publicVerificationKey">,
): Route {
  return createPortableRecordRoute({
    read: createPortableRecordReader(main.withActor),
    dailyRoot: PENDING_DAILY_ROOT,
    origin,
    ...createReceiptAdditionsFor(main.withActor),
    signList: listSignerOf(signer),
  });
}

// NF-S-EVID-IZVOZ-SRV: the student's own evidence up to the last confirmed revision.
export {
  createEvidenceExportRoute,
  createEvidenceExportRouteFor,
  ownWorksExportNotice,
} from "./evidence-export.ts";

// OC-83: the record of the published grade of the student's own work.
export { createGradeRecordRoute, createGradeRecordRouteFor } from "./grade-record.ts";

// NF-PORTFELJ: the student's process portfolio across the whole study.
import { processPortfolioLabels } from "./evidence-export.ts";
import { createProcessPortfolioRoute } from "./process-portfolio.ts";

export {
  createProcessPortfolioRoute,
  type ProcessPortfolioRouteDeps,
} from "./process-portfolio.ts";

/** The portfolio route over main's application withActor; daily roots stay pending until they are stored. */
export function createProcessPortfolioRouteFor(
  main: Pick<Databases["main"], "withActor">,
  origin: string | null,
): Route {
  return createProcessPortfolioRoute({
    read: createPortfolioReader(main.withActor),
    dailyRoot: PENDING_DAILY_ROOT,
    origin,
    ...createReceiptAdditionsFor(main.withActor),
    labels: { receiptPdf: receiptPdfHr, portfolio: processPortfolioLabels() },
  });
}
