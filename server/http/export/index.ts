import { createHash } from "node:crypto";

import { ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createWorkFileNameReader,
  createWorkFiles,
  type WorkFileNameReader,
  type WorkFiles,
} from "../../database/index.ts";
import {
  type PrintedFacts,
  createSnapshotPdf,
  exportFileName,
  freezePdfSource,
  hasListedSources,
  styledCitations,
  uncitedOf,
  highlightsOf,
  type UncitedSources,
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
import {
  createWorkImageLoaderFor,
  WORK_FILE_TYPES,
  type ScopedImageLoader,
} from "../work-export/index.ts";
import { readPdfSource, type PdfSource, type ReadPdfSource } from "./read-source.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const DAY_MS = 24 * 60 * 60 * 1_000;
const PROBLEMS = new Map<string, number>([
  ["unauthorized", 401],
  ["not_found", 404],
  ["unavailable", 503],
]);

type PdfDeps = readonly [
  read: ReadPdfSource,
  convert: ConvertDocx | undefined,
  images?: ScopedImageLoader | undefined,
  /** R-94: keeps the hash of a PDF issued from the submitted text. */
  issued?: WorkFiles["issued"] | undefined,
  fileName?: WorkFileNameReader | undefined,
];

export const createWorkPdfRoute = (...deps: PdfDeps): Route =>
  pdfRoute("work.export-pdf.get", () => ({}), ...deps);

/** ED-POB-106: the same PDF, whose literature also lists the uncited sources the student picked. */
export const createWorkPdfWithUncitedRoute = (...deps: PdfDeps): Route =>
  pdfRoute(
    "work.export-pdf-with-uncited.get",
    (url) => {
      const query = new URLSearchParams((url ?? "").split("?").slice(1).join("?"));
      if ([...query.keys()].some((key) => key !== "uncited")) return "invalid";
      const uncited = uncitedOf(query);
      return uncited === "invalid" ? "invalid" : { uncited };
    },
    ...deps,
  );

/** ED-POB-115: the PDF with the choices of the student: marker colors and uncited sources. */
export const createWorkPdfChoiceRoute = (...deps: PdfDeps): Route =>
  pdfRoute(
    "work.export-pdf-choice.get",
    (url) => {
      const query = new URLSearchParams((url ?? "").split("?").slice(1).join("?"));
      if ([...query.keys()].some((key) => key !== "uncited" && key !== "highlights"))
        return "invalid";
      const highlights = highlightsOf(query);
      const uncited = query.has("uncited") ? uncitedOf(query) : undefined;
      if (highlights === "invalid" || uncited === "invalid") return "invalid";
      return { uncited, highlights };
    },
    ...deps,
  );

/** What the fields of a PDF print; undefined: the snapshot's own, with the time a draft was asked for. */
function printedFacts({
  kind,
  savedAt,
  dateHidden,
  fields,
}: Extract<PdfSource, { status: "found" }>): PrintedFacts | undefined {
  if (dateHidden) return {};
  if (savedAt !== undefined) return { savedAt, ...fields };
  return kind === "submitted" ? { ...fields } : undefined;
}

type PdfChoice = {
  readonly uncited?: UncitedSources | undefined;
  readonly highlights?: "none" | undefined;
};

function pdfRoute(
  id: "work.export-pdf.get" | "work.export-pdf-with-uncited.get" | "work.export-pdf-choice.get",
  listed: (url: string | undefined) => PdfChoice | "invalid",
  ...[read, convert, images, issued, fileName]: PdfDeps
): Route {
  const contract = ROUTES.find((route) => route.id === id);
  if (contract === undefined) throw new Error(`Missing ${id} contract`);
  let rendering = false;
  return {
    contract,
    async handle(request, response, params) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const assignment = params?.assignmentId ?? "";
      const document = workIdFromPath(params?.documentId ?? "");
      if (!UUID.test(assignment) || document === null)
        return sendProblem(response, 404, "not_found");
      const choice = listed(request.url);
      if (choice === "invalid") return sendProblem(response, 422, "invalid_input");
      const { uncited, highlights } = choice;
      const source = await read(token, assignment, document);
      if (source.status !== "found")
        return sendProblem(response, PROBLEMS.get(source.status) ?? 503, source.status);
      if (!hasListedSources(source.body, uncited))
        return sendProblem(response, 422, "invalid_input");
      if (convert === undefined || rendering) return sendProblem(response, 503, "unavailable");
      rendering = true;
      try {
        const snapshot = await freezePdfSource({
          ...source,
          citations: styledCitations(source.citationStyle, uncited, source.citationSpec),
          ...(highlights && { highlights }),
          expiresAt: new Date(Date.now() + DAY_MS).toISOString(),
          cover: {
            institution: source.institution,
            unit: "",
            workType: source.title,
            student: source.student,
            mentor: "",
          },
        });
        if (snapshot === null) return sendProblem(response, 503, "unavailable");
        const { pdf, docx, format, outputSha256, reportHash } = await createSnapshotPdf(
          snapshot,
          MERLIN_LABELS.exportLabels,
          convert,
          undefined,
          images?.(token, document),
          printedFacts(source),
        );
        if (source.kind === "submitted" && issued !== undefined) {
          const content = source.hash ?? createHash("sha256").update(source.body).digest("hex");
          try {
            await issued(token, document, content, outputSha256);
          } catch (error) {
            // The file is still handed out; it only stays unknown to work.submitted-file.get.
            reportServerError("route", error, requestIdOf(response), id);
          }
        }
        // Reading the PDF also admits a teacher. Only the independent owner check
        // for this token and document can name the file, never the cover.
        let name = "rad.pdf";
        try {
          const facts = await fileName?.(token, document);
          if (facts) {
            name = exportFileName(
              {
                ...facts,
                workType: WORK_FILE_TYPES[facts.workType],
                title: source.fields.title,
              },
              "pdf",
            );
          }
        } catch (error) {
          reportServerError("route", error, requestIdOf(response), id);
        }
        return sendJson(
          response,
          200,
          {
            filename: "rad.pdf",
            pdfBase64: pdf.toString("base64"),
            format,
            outputSha256,
            reportHash,
            ...(format === "pdf"
              ? { docxBase64: docx.toString("base64"), noticeKey: "workExport.plainPdf" }
              : {}),
          },
          { "x-export-filename": encodeURIComponent(name) },
        );
      } catch {
        return sendProblem(response, 503, "unavailable");
      } finally {
        rendering = false;
      }
    },
  };
}

type PdfFactoryArguments = readonly [
  main: Pick<Databases["main"], "withActor">,
  rendererOrigin: string | undefined,
  storage?: { env: NodeJS.ProcessEnv; root: string },
];

const pdfDepsFor = (...[main, rendererOrigin, storage]: PdfFactoryArguments): PdfDeps => [
  readPdfSource(main.withActor),
  localPdfConverter(rendererOrigin),
  storage && createWorkImageLoaderFor(main, storage),
  createWorkFiles(main.withActor).issued,
  createWorkFileNameReader(main.withActor),
];

export function createWorkPdfRouteFor(...all: PdfFactoryArguments): Route {
  return createWorkPdfRoute(...pdfDepsFor(...all));
}

export function createWorkPdfChoiceRouteFor(...all: PdfFactoryArguments): Route {
  return createWorkPdfChoiceRoute(...pdfDepsFor(...all));
}

export function createWorkPdfWithUncitedRouteFor(...all: PdfFactoryArguments): Route {
  return createWorkPdfWithUncitedRoute(...pdfDepsFor(...all));
}

// SRV-1807: the 24 hour link to the export package and the confirmation for the registrar.
export {
  createSubmissionPackageRoutes,
  createSubmissionPackageRoutesFor,
  type SubmissionPackageRouteDeps,
} from "./submission-package.ts";
// SRV-V14-SHEET-CSV: the CSV of one sheet of a spreadsheet work.
export { createSheetCsvRoute, createSheetCsvRouteFor } from "./sheet-csv.ts";

// SRV-V14-SHEET-XLSX: the .xlsx of a saved version of a spreadsheet work.
export {
  createSheetXlsxRoute,
  createSheetXlsxRouteFor,
  createVerifiedSheetXlsxRouteFor,
} from "./sheet-xlsx.ts";
