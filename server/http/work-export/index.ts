// GET /api/v1/works/{documentId}/export (work.export.get, SRV-1310, plan M8.4):
// the DOCX of one saved version of a work, for its owner and the teacher of its
// assignment. The HTTP edge only, as work-versions.ts: a live session cookie
// (401), the work id decoded once by workIdFromPath (one that is not a work id
// is the same 404 as another's work, C-23), the closed query (format docx;
// pdf is not ready and is 422; an optional revision as versionId), then
// server/database/work-export for the text of the version. The text is frozen
// as an export snapshot (SRV-1309) and the bytes are rendered from that
// snapshot only, so the same version gives the same bytes and the same
// X-Export-Snapshot-Sha256 every time. A throw is 503 and reported; a row the
// port could not vouch for is 503 with one line naming its closed reason.
import type { ServerResponse } from "node:http";

import { isWorkId, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createTeacherWork,
  createWorkAttachments,
  createWorkCommentsReader,
  createWorkExportFormatReader,
  createWorkExportReader,
  createWorkFileNameReader,
  type WorkFileNameReader,
  type WorkCommentsReader,
  createWorkPlanStore,
  type WorkPlanStore,
  type WorkExportFormatReader,
  type WorkExportReader,
} from "../../database/index.ts";
import { createAttachmentBytesReaderFor } from "../attachments/index.ts";
import { workImageLoader, type ScopedImageLoader } from "./images.ts";
import {
  hasListedSources,
  pageSetupOf,
  captionListsOf,
  renderWorkDocxWithImages,
  type CaptionListKind,
  styledCitations,
  uncitedOf,
  highlightsOf,
  type UncitedSources,
} from "../../downloads/index.ts";
import { dispositionOf } from "./disposition.ts";
import { createWorkExportOdtRoute } from "./odt.ts";
import { merlinHr } from "../../../locales/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  reportServerError,
  requestIdOf,
  sendProblem,
  type Databases,
  type Route,
} from "../index.ts";

function contractOf(
  id:
    | "work.export.get"
    | "work.export-with-uncited.get"
    | "work.export-choice.get"
    | "work.export-with-lists.get"
    | "work.export-with-all-lists.get"
    | "work.export-comments.get"
    | "work.export-with-abbreviations.get"
    | "work.export-chapter.get",
): Route["contract"] {
  const found = ROUTES.find((route) => route.id === id);
  if (found === undefined) throw new Error(`no contract ${id}`);
  return found;
}

const DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const REVISION = /^[1-9][0-9]{0,15}$/;

/** One line on stderr: a closed reason code and the request id, never an id or work content. */
function unavailable(response: ServerResponse, reason: string): void {
  try {
    console.error(
      JSON.stringify({
        event: "work_export_unavailable",
        reason,
        requestId: requestIdOf(response),
      }),
    );
  } catch {
    // A broken stderr must not turn the 503 into a crash.
  }
}

type Asked =
  | {
      readonly revision: number | null;
      readonly uncited?: UncitedSources;
      readonly highlights?: "none";
      readonly lists?: readonly CaptionListKind[];
      readonly chapter?: string;
    }
  | "invalid";

const queryOf = (url: string | undefined): URLSearchParams =>
  new URLSearchParams((url ?? "").split("?").slice(1).join("?"));

/** The closed query: format is docx (pdf is refused, not ready) and versionId a revision. */
function askedOf(url: string | undefined): Asked {
  const query = queryOf(url);
  const keys = [...query.keys()];
  if (keys.some((key) => key !== "format" && key !== "versionId")) return "invalid";
  if (query.getAll("format").length !== 1) return "invalid";
  if (query.get("format") !== "docx") return "invalid";
  return revisionOf(query);
}

/** The closed query of ED-POB-106: the uncited sources to list, and versionId a revision. */
function withUncitedOf(url: string | undefined): Asked {
  const query = queryOf(url);
  const keys = [...query.keys()];
  if (keys.some((key) => key !== "uncited" && key !== "versionId")) return "invalid";
  const uncited = uncitedOf(query);
  const asked = revisionOf(query);
  return uncited === "invalid" || asked === "invalid" ? "invalid" : { ...asked, uncited };
}

/** The closed query of ED-POB-115: every part optional. */
function choiceOf(url: string | undefined): Asked {
  const query = queryOf(url);
  const known = ["highlights", "uncited", "versionId"];
  if ([...query.keys()].some((key) => !known.includes(key))) return "invalid";
  const highlights = highlightsOf(query);
  const uncited = query.has("uncited") ? uncitedOf(query) : undefined;
  const asked = revisionOf(query);
  if (highlights === "invalid" || uncited === "invalid" || asked === "invalid") return "invalid";
  return { ...asked, ...(uncited && { uncited }), ...(highlights && { highlights }) };
}

/** ED-POB-129-SRV: format and lists are required; uncited is for the DOCX alone. */
function withAllListsOf(url: string | undefined): Asked {
  const query = queryOf(url);
  const known = ["format", "lists", "uncited", "versionId"];
  if ([...query.keys()].some((key) => !known.includes(key))) return "invalid";
  if (query.getAll("format").length !== 1) return "invalid";
  const format = query.get("format");
  if (format !== "docx" && format !== "odt") return "invalid";
  const lists = captionListsOf(query);
  if (lists === "invalid" || lists.length === 0) return "invalid";
  const uncited = query.has("uncited") ? uncitedOf(query) : undefined;
  if (uncited === "invalid" || (uncited !== undefined && format === "odt")) return "invalid";
  const asked = revisionOf(query);
  return asked === "invalid" ? "invalid" : { ...asked, lists, ...(uncited && { uncited }) };
}

/** The published lists route knows no appendices (ED-POB-130: that is the route below). */
function withListsOf(url: string | undefined): Asked {
  const asked = withAllListsOf(url);
  return asked !== "invalid" && asked.lists?.includes("appendices") ? "invalid" : asked;
}

/** ED-POB-51-SRV: format is required, as for the lists; the DOCX is the only one. */
function withAbbreviationsOf(url: string | undefined): Asked {
  const query = queryOf(url);
  const known = ["format", "lists", "uncited", "versionId"];
  if ([...query.keys()].some((key) => !known.includes(key))) return "invalid";
  if (query.getAll("format").length !== 1 || query.get("format") !== "docx") return "invalid";
  const lists = captionListsOf(query);
  const uncited = query.has("uncited") ? uncitedOf(query) : undefined;
  if (lists === "invalid" || lists.includes("appendices") || uncited === "invalid")
    return "invalid";
  const asked = revisionOf(query);
  return asked === "invalid" ? "invalid" : { ...asked, lists, ...(uncited && { uncited }) };
}

const HEADING_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** ED-POB-53-SRV: format and the id of the heading of the chapter are required. */
function chapterOf(url: string | undefined): Asked {
  const query = queryOf(url);
  const known = ["format", "chapter", "versionId"];
  if ([...query.keys()].some((key) => !known.includes(key))) return "invalid";
  if (query.getAll("format").length !== 1 || query.get("format") !== "docx") return "invalid";
  const chapter = query.get("chapter");
  if (query.getAll("chapter").length !== 1 || chapter === null || !HEADING_ID.test(chapter))
    return "invalid";
  const asked = revisionOf(query);
  return asked === "invalid" ? "invalid" : { ...asked, chapter };
}

function revisionOf(query: URLSearchParams): Asked {
  if (query.getAll("versionId").length > 1) return "invalid";
  const version = query.get("versionId");
  if (version === null) return { revision: null };
  return REVISION.test(version) && Number.isSafeInteger(Number(version))
    ? { revision: Number(version) }
    : "invalid";
}

type ExportDeps = readonly [
  read: WorkExportReader,
  format: WorkExportFormatReader,
  images?: ScopedImageLoader | undefined,
  /** ED-NOV-21-SRV: names the student's own file; without it the file is "rad". */
  fileName?: WorkFileNameReader,
];

export const createWorkExportRoute = (...deps: ExportDeps): Route =>
  exportRoute(contractOf("work.export.get"), askedOf, deps);

/** ED-POB-53-SRV: the DOCX of one chapter of the work, without the cover and the literature. */
export const createWorkExportChapterRoute = (...deps: ExportDeps): Route =>
  exportRoute(contractOf("work.export-chapter.get"), chapterOf, deps);

/** ED-POB-106: the same DOCX, whose literature also lists the uncited sources the student picked. */
export const createWorkExportWithUncitedRoute = (...deps: ExportDeps): Route =>
  exportRoute(contractOf("work.export-with-uncited.get"), withUncitedOf, deps);

/** ED-POB-115: the DOCX with the choices of the student. */
export const createWorkExportChoiceRoute = (...deps: ExportDeps): Route =>
  exportRoute(contractOf("work.export-choice.get"), choiceOf, deps);

/** ED-POB-58: the same DOCX with the comments the reader of the work sees in the editor. */
export const createWorkExportCommentsRoute = (
  comments: WorkCommentsReader,
  deps: ExportDeps,
): Route => exportRoute(contractOf("work.export-comments.get"), choiceOf, deps, comments);

/** ED-POB-129-SRV: the DOCX or the ODT, by format, with the lists of captions. */
export const createWorkExportWithListsRoute = (...deps: ExportDeps): Route =>
  listsRoute(contractOf("work.export-with-lists.get"), withListsOf, ...deps);

/** ED-POB-130: the same, which may also list the appendices. */
export const createWorkExportWithAllListsRoute = (...deps: ExportDeps): Route =>
  listsRoute(contractOf("work.export-with-all-lists.get"), withAllListsOf, ...deps);

function listsRoute(
  contract: Route["contract"],
  askedOf: (url: string | undefined) => Asked,
  ...deps: ExportDeps
): Route {
  const docx = exportRoute(contract, askedOf, deps);
  const odt = createWorkExportOdtRoute(deps[0], deps[1], contract, askedOf, deps[3]);
  return {
    contract,
    handle: (request, response, params) =>
      (queryOf(request.url).get("format") === "odt" ? odt : docx).handle(request, response, params),
  };
}

/** ED-POB-51-SRV: the DOCX with the list of the abbreviations the plan of the work keeps. */
export function createWorkExportWithAbbreviationsRoute(
  plan: Pick<WorkPlanStore, "read">,
  ...deps: ExportDeps
): Route {
  const contract = contractOf("work.export-with-abbreviations.get");
  return exportRoute(contract, withAbbreviationsOf, deps, undefined, plan);
}

function exportRoute(
  contract: Route["contract"],
  askedOf: (url: string | undefined) => Asked,
  [read, format, images, fileName]: ExportDeps,
  commentsOf?: WorkCommentsReader,
  plan?: Pick<WorkPlanStore, "read">,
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
      const asked = askedOf(request.url);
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
        if (!hasListedSources(source.body, asked.uncited))
          return sendProblem(response, 422, "invalid_input");
        // Read after the text: app.read_work_export has decided access and logged the read.
        const { faculty, citationStyle, citationSpec, printVersion, fields, dateHidden } =
          await formatOf(source.kind);
        const pageSetup = pageSetupOf(faculty, "word", printVersion);
        const comments = await commentsOf?.(token, documentId);
        if (comments && comments.status !== "found") {
          if (comments.status === "unauthenticated")
            return sendProblem(response, 401, "unauthorized");
          if (comments.status === "not_found") return sendProblem(response, 404, "not_found");
          unavailable(response, comments.reason);
          return sendProblem(response, 503, "unavailable");
        }
        // The plan is the owner's alone: another reader's export has no list.
        const kept = await plan?.read(token, documentId);
        if (kept && kept.status !== "ok" && kept.status !== "not_found") {
          if (kept.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
          return sendProblem(response, 503, "unavailable");
        }
        const abbreviations =
          kept?.status === "ok" ? kept.plan.terms.filter((t) => t.kind === "abbreviation") : [];
        const docx = await renderWorkDocxWithImages(
          {
            body: source.body,
            revision: source.revision,
            savedAt: source.savedAt,
            dateHidden,
            ...(asked.lists && { lists: asked.lists }),
            ...(asked.chapter !== undefined && { chapter: asked.chapter }),
            ...(abbreviations.length > 0 && { abbreviations }),
            labels: merlinHr.exportLabels,
            pageSetup,
            citations: styledCitations(citationStyle, asked.uncited, citationSpec),
            fields,
            ...(asked.highlights && { highlights: asked.highlights }),
            ...(comments && {
              comments: { list: comments.comments, labels: merlinHr.exportComments },
            }),
          },
          images?.(token, documentId),
        );
        if (docx.status === "unreadable") {
          if (docx.reason === "no_chapter") return sendProblem(response, 422, "invalid_input");
          unavailable(response, docx.reason);
          return sendProblem(response, 503, "unavailable");
        }
        const bytes = docx.bytes;
        response.writeHead(200, {
          "content-type": DOCX_TYPE,
          "content-length": String(bytes.byteLength),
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
            "docx",
          ),
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
          "x-export-snapshot-sha256": docx.snapshotSha256,
        });
        response.end(Buffer.from(bytes));
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

export type { ScopedImageLoader };

export function createWorkImageLoaderFor(
  main: Pick<Databases["main"], "withActor">,
  storage: { env: NodeJS.ProcessEnv; root: string },
): ScopedImageLoader {
  return workImageLoader(
    createWorkAttachments(main.withActor),
    createTeacherWork(main.withActor),
    createAttachmentBytesReaderFor(main, storage.env, storage.root),
  );
}

type ImageStorage = { env: NodeJS.ProcessEnv; root: string };

const exportDepsFor = (
  main: Pick<Databases["main"], "withActor">,
  storage?: ImageStorage,
): ExportDeps => [
  createWorkExportReader(main.withActor),
  createWorkExportFormatReader(main.withActor),
  storage && createWorkImageLoaderFor(main, storage),
  createWorkFileNameReader(main.withActor),
];

/** ED-POB-129-SRV: the route with the lists of captions, over the same readers. */
export function createWorkExportWithListsRouteFor(
  main: Pick<Databases["main"], "withActor">,
  storage?: ImageStorage,
): Route {
  return createWorkExportWithListsRoute(...exportDepsFor(main, storage));
}

export function createWorkExportWithAllListsRouteFor(
  main: Pick<Databases["main"], "withActor">,
  storage?: ImageStorage,
): Route {
  return createWorkExportWithAllListsRoute(...exportDepsFor(main, storage));
}

/** ED-POB-51-SRV: the route with the abbreviations, over the same readers and the plan. */
export function createWorkExportWithAbbreviationsRouteFor(
  main: Pick<Databases["main"], "withActor">,
  storage?: ImageStorage,
): Route {
  return createWorkExportWithAbbreviationsRoute(
    createWorkPlanStore(main.withActor),
    ...exportDepsFor(main, storage),
  );
}

/** The route over main's application withActor. */
export function createWorkExportRouteFor(
  main: Pick<Databases["main"], "withActor">,
  storage?: ImageStorage,
): Route {
  return createWorkExportRoute(...exportDepsFor(main, storage));
}

export function createWorkExportChapterRouteFor(
  main: Pick<Databases["main"], "withActor">,
  storage?: ImageStorage,
): Route {
  return createWorkExportChapterRoute(...exportDepsFor(main, storage));
}

/** ED-POB-106: the DOCX with the uncited sources the student lists, over the same readers. */
export function createWorkExportWithUncitedRouteFor(
  main: Pick<Databases["main"], "withActor">,
  storage?: ImageStorage,
): Route {
  return createWorkExportWithUncitedRoute(...exportDepsFor(main, storage));
}

/** ED-POB-115: the DOCX with the choices of the student, over the same readers. */
export function createWorkExportChoiceRouteFor(
  main: Pick<Databases["main"], "withActor">,
  storage?: ImageStorage,
): Route {
  return createWorkExportChoiceRoute(...exportDepsFor(main, storage));
}

/** ED-POB-58: the DOCX with the comments of the work, over the same readers and the list of comments. */
export function createWorkExportCommentsRouteFor(
  main: Pick<Databases["main"], "withActor">,
  storage?: ImageStorage,
): Route {
  return createWorkExportCommentsRoute(
    createWorkCommentsReader(main.withActor),
    exportDepsFor(main, storage),
  );
}

// NF-S-REPOZITORIJ-SRV: the package of a defended thesis for the repository.
export {
  createRepositoryPackageRoute,
  createRepositoryPackageRouteFor,
  createRepositoryPackageSecondRoute,
  createRepositoryPackageSecondRouteFor,
} from "./repository-package.ts";

/** NF-S-IZVOZ-SVE-SRV: the words of the DOCX, for the worker's package of all of a person's works. */
export const WORK_DOCX_LABELS = merlinHr.exportLabels;
/** ED-NOV-21: the words for the kind of work in an exported filename, also for PDF. */
export const WORK_FILE_TYPES = merlinHr.fileWorkTypes;
/** DAN-1684: said in that package of a work with a text that cannot be printed now. */
export const PACKAGE_NOT_PRINTED_NOTICE = merlinHr.packageNotPrinted;

// IZVOZ-ODT-SRV: the ODT of a saved version of a work.
export { createWorkExportOdtRoute, createWorkExportOdtRouteFor } from "./odt.ts";
export { createWorkExportRulesRoute, createWorkExportRulesRouteFor } from "./rules.ts";
export { createWorkPageShapeRoute, createWorkPageShapeRouteFor } from "./page-shape.ts";
export {
  createWorkCitationStylePutRoute,
  createWorkCitationStyleRoute,
  createWorkCitationStyleRoutesFor,
} from "./citation-style.ts";
export { createWorkExportTextRoute, createWorkExportTextRouteFor } from "./text.ts";
