// GET /api/v1/works/{documentId}/repository-package (work.repository-package.get,
// NF-S-REPOZITORIJ-SRV): the package of a defended thesis for the repository, for
// the student owner only. The HTTP edge: a live session cookie (401), the work id
// decoded once by workIdFromPath, then server/database/repository-package for
// everything the package is made of. Another's work, a mentor, the faculty and a
// work that is not a thesis are one 404 (C-23); before the defense it is 409. The
// text is frozen as an export snapshot and rendered to PDF by the same converter
// as work.export-pdf.get; PDF/A is reported only when a verifier confirmed those
// bytes, otherwise it is a plain PDF and the gap `pdfa`. Nothing here says who
// wrote the work (PRODUCT 5 rule 1) and no provenance record is taken in. A throw
// or a row the port could not vouch for is 503 and one line naming a closed reason.
import { ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createRepositoryPackageReader,
  type RepositoryPackageReader,
} from "../../database/index.ts";
import {
  createSnapshotPdf,
  freezePdfSource,
  localPdfConverter,
  type ConvertDocx,
} from "../../downloads/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Databases,
  type Route,
} from "../index.ts";
import { MERLIN_LABELS } from "../merlin-roster/index.ts";

const CONTRACT = (() => {
  const found = ROUTES.find((route) => route.id === "work.repository-package.get");
  if (found === undefined) throw new Error("no contract work.repository-package.get");
  return found;
})();

const DAY_MS = 24 * 60 * 60 * 1_000;
/** A verifier of PDF/A bytes; none is wired at runtime, so the package is a plain PDF and says so. */
type Verify = Parameters<typeof createSnapshotPdf>[3];
/** The PDF as the contract bounds it: 32 MiB, which is 44 739 244 characters of base64. */
const MAX_PDF_BYTES = 32 * 1024 * 1024;
const GAPS = ["keywords", "language", "licence"] as const;
const GAPS_PLAIN = ["keywords", "language", "licence", "pdfa"] as const;

export function createRepositoryPackageRoute(
  read: RepositoryPackageReader,
  convert: ConvertDocx | undefined,
  verify?: Verify,
): Route {
  return {
    contract: CONTRACT,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const documentId = workIdFromPath(params?.documentId ?? "");
      if (documentId === null) return sendProblem(response, 404, "not_found");
      try {
        const source = await read(token, documentId);
        if (source.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (source.status === "not_found") return sendProblem(response, 404, "not_found");
        if (source.status === "not_defended" || source.status === "not_submitted")
          return sendProblem(response, 409, "conflict");
        if (source.status === "unavailable") return sendProblem(response, 503, "unavailable");
        if (convert === undefined) return sendProblem(response, 503, "unavailable");
        const snapshot = await freezePdfSource({
          body: source.body,
          kind: source.kind,
          expiresAt: new Date(Date.parse(source.savedAt) + DAY_MS).toISOString(),
          // The style of the submission comes with the other packages (DAN-1678).
          citations: { kind: "legacy" },
          cover: {
            institution: source.institution,
            unit: "",
            workType: "",
            student: source.student,
            mentor: source.advisor ?? "",
          },
        });
        if (snapshot === null) return sendProblem(response, 503, "unavailable");
        const { pdf, format, outputSha256, reportHash } = await createSnapshotPdf(
          snapshot,
          MERLIN_LABELS.exportLabels,
          convert,
          verify,
        );
        if (pdf.byteLength > MAX_PDF_BYTES) return sendProblem(response, 503, "unavailable");
        return sendJson(response, 200, {
          standard: "dublin-core",
          metadata: {
            title: source.topicTitle ?? source.workTitle,
            creator: source.student,
            advisor: source.advisor,
            committee: source.committee,
            date: source.date,
            type: source.workType,
            publisher: source.institution,
            language: null,
            subject: [],
            description: source.abstract,
          },
          licence: null,
          pdf: {
            filename: "rad.pdf",
            revision: source.revision,
            format,
            pdfBase64: pdf.toString("base64"),
            outputSha256,
            reportHash,
          },
          gaps: format === "pdfa-2u" ? GAPS : GAPS_PLAIN,
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The route over main's application withActor. */
export function createRepositoryPackageRouteFor(
  main: Pick<Databases["main"], "withActor">,
  rendererOrigin: string | undefined,
): Route {
  return createRepositoryPackageRoute(
    createRepositoryPackageReader(main.withActor),
    localPdfConverter(rendererOrigin),
  );
}
