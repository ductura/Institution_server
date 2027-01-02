// GET and POST /api/v1/works/{documentId}/imports (work.imports.get, SRV-F4-PM2-R14-SRV),
// POST /api/v1/works/{documentId}/imports/preview (work.imports.preview.post,
// UVOZ-DOCX-FUSNOTE-SRV: a DOCX as document v4, nothing stored) and
// POST /api/v1/works/{documentId}/imports/{importId}/confirm (work.imports.post
// and work.imports.confirm.post, SRV-1803; M8.2, M8.2b, D-282, D-290 to D-292;
// contract docs/adr/import-contract.md). The HTTP edge only, as direct-edit: a
// live session cookie (401), the work id decoded once by workIdFromPath (one
// that is not a work id is the same 404 as another's work, C-23), the media
// type, the bounded body and its shape. For an import the database gate comes
// first, so a work that does not take an import (403) or is not the caller's
// (404) costs no read of the file; then server/import reads the file and
// builds the manifest, and server/database/import stores it. The preview is
// marked source import and evidence kind imported. A throw is 503 and
// reported; no byte or name of the file reaches a log or an error.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  IMPORT_CONFIRM_ERRORS,
  IMPORT_PENDING_LIFETIME_MS,
  IMPORT_READ_LIMITS,
  isWorkId,
  MAX_IMPORT_RAW_BYTES,
  ROUTES,
  UUID_V4_PATTERN,
  workIdFromPath,
} from "../../contracts/index.ts";
import {
  createImports,
  createStudioImports,
  type ImportRefusal,
  type Imports,
  type WithActor,
} from "../../database/index.ts";
import {
  checkImportSize,
  inspectStudio,
  hasPdfHeader,
  importFormatOf,
  prepareDocxImport,
  prepareDocxImportV4,
  prepareOdtImportV5,
  preparePdfImport,
  requestIds,
  seededUuid,
  type ImageAttachment,
  type ImportComments,
} from "../../import/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import { type ImportImageStore, withoutMetadata } from "../attachments/index.ts";

import {
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

import {
  CEILING_IMPORT_SIZE_LIMITER,
  createImportSizeLimiterFor,
  type ImportSizeLimiter,
} from "./size-limits.ts";

const find = (id: string) => {
  const found = ROUTES.find((route) => route.id === id);
  if (found === undefined) throw new Error(`no contract ${id}`);
  return found;
};
const POST_CONTRACT = find("work.imports.post");
const CONFIRM_CONTRACT = find("work.imports.confirm.post");
const LIST_CONTRACT = find("work.imports.get");
const PREVIEW_CONTRACT = find("work.imports.preview.post");
const PREVIEW_IMAGES_CONTRACT = find("work.imports.preview-images.post");
const PREVIEW_LISTS_CONTRACT = find("work.imports.preview-lists.post");
const REVIEW_CONTRACT = find("work.imports.review.post");
const REVIEW_FULL_CONTRACT = find("work.imports.review-full.post");
const PREVIEW_FULL_CONTRACT = find("work.imports.preview-full.post");
const REVIEW_CITED_CONTRACT = find("work.imports.review-cited.post");
const PREVIEW_CITED_CONTRACT = find("work.imports.preview-cited.post");
const REVIEW_FILE_CONTRACT = find("work.imports.review-file.post");
const PREVIEW_FILE_CONTRACT = find("work.imports.preview-file.post");
const REVIEW_ODT_CONTRACT = find("work.imports.review-odt.post");
const FILE_CONTRACT = find("work.imports.file.post");
const CONFIRM_BODY = CONFIRM_CONTRACT.request.body!;
const BODY_TIMEOUT_MS = 15_000;
const UUID_V4 = new RegExp(UUID_V4_PATTERN, "u");

/** A closed refusal of the port; `notFound` names the 404 of the route. */
function refusalOf(
  response: ServerResponse,
  status: ImportRefusal["status"],
  notFound: string,
): void {
  if (status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (status === "not_found") return sendProblem(response, 404, notFound);
  if (status === "invalid") return sendProblem(response, 422, "invalid_input");
  return sendProblem(response, 503, "unavailable");
}

const isJson = (types: string[] | undefined) =>
  types?.length === 1 && types[0]?.split(";")[0]?.trim().toLowerCase() === "application/json";

type ReceivedFile = {
  readonly token: string;
  readonly documentId: string;
  readonly bytes: Buffer;
  readonly fileName: string | null;
  readonly requestKey: string | undefined;
  /** False when the student keeps the citations of the file as text (work.imports.file.post). */
  readonly citations: boolean;
};

/**
 * The edge the file routes share, each with its own contract: cookie (401), work id (404), media type
 * (415), the bounded body and its shape, standard Base64 and the file limit
 * (413). Nothing when the answer was already sent.
 */
async function receiveFile(
  contract: typeof POST_CONTRACT,
  request: Parameters<Route["handle"]>[0],
  response: ServerResponse,
  params: Parameters<Route["handle"]>[2],
): Promise<ReceivedFile | void> {
  const token = liveSessionTokenFromCookie(request.headers.cookie);
  if (token === undefined) return refuse(response, 401, "unauthorized");
  const documentId = workIdFromPath(params?.documentId ?? "");
  if (documentId === null || !isWorkId(documentId)) return refuse(response, 404, "not_found");
  if (!isJson(request.headersDistinct["content-type"])) {
    return refuse(response, 415, "unsupported_media_type");
  }
  const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes!, BODY_TIMEOUT_MS);
  if (!raw.ok) return refuse(response, raw.status, raw.reason);
  const json = parseJson(raw.bytes);
  if (!json.ok) return sendProblem(response, 400, "invalid_json");
  if (!Value.Check(contract.request.body!, json.value))
    return sendProblem(response, 422, "invalid_input");
  const {
    fileBase64,
    fileName,
    requestKey,
    citations = true,
  } = json.value as {
    fileBase64: string;
    fileName: string | null;
    requestKey?: string;
    citations?: boolean;
  };
  const bytes = Buffer.from(fileBase64, "base64");
  // Standard Base64 only: the bytes must give back exactly the text sent.
  if (bytes.toString("base64") !== fileBase64) return sendProblem(response, 422, "invalid_input");
  if (bytes.length > MAX_IMPORT_RAW_BYTES) return sendProblem(response, 413, "body_too_large");
  return { token, documentId, bytes, fileName, requestKey: requestKey?.toLowerCase(), citations };
}

/**
 * UVOZ-VECI-PROJEKTNI-SRV: after the gate (so another's work stays 404), the
 * limit of the faculty and the work type; a file above it is 413
 * body_too_large, exactly the limit passes. True when the answer was sent.
 */
async function refusedBySize(
  sizes: ImportSizeLimiter,
  response: ServerResponse,
  token: string,
  documentId: string,
  byteLength: number,
): Promise<boolean> {
  const limit = await sizes.forDocument(token, documentId);
  if (limit === "unavailable") {
    sendProblem(response, 503, "unavailable");
    return true;
  }
  if (checkImportSize(byteLength, limit).ok) return false;
  sendProblem(response, 413, "body_too_large");
  return true;
}

/** ED-POB-36-SRV: the comments of the DOCX as the answers publish them. */
const commentFields = ({ comments, unread }: ImportComments) => ({
  comments,
  commentsUnread: unread,
});

/** Until when the student may confirm a prepared import, and over which revision. */
const pendingFields = (stored: { baseRevision: number; preparedAt: string }) => ({
  baseRevision: stored.baseRevision,
  expiresAt: new Date(Date.parse(stored.preparedAt) + IMPORT_PENDING_LIFETIME_MS).toISOString(),
});

export function createImportPostRoute(
  imports: Imports,
  sizes: ImportSizeLimiter = CEILING_IMPORT_SIZE_LIMITER,
): Route {
  return {
    contract: POST_CONTRACT,
    async handle(request, response, params) {
      const received = await receiveFile(POST_CONTRACT, request, response, params);
      if (!received) return;
      const { token, documentId, bytes, fileName, requestKey } = received;
      try {
        const gate = await imports.gate(token, documentId);
        if (gate.status === "not_allowed") return sendProblem(response, 403, "import_not_allowed");
        if (gate.status !== "allowed") return refusalOf(response, gate.status, "not_found");
        if (await refusedBySize(sizes, response, token, documentId, bytes.length)) return;
        const input = {
          bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
          documentId,
          fileName,
          limits: IMPORT_READ_LIMITS,
        };
        // ARH-S9b: under a request key the import and its nodes get ids read from the key, so the
        // file read again gives the manifest the first request stored.
        const ids =
          requestKey === undefined
            ? undefined
            : requestIds([POST_CONTRACT.id, documentId], requestKey);
        const importId = ids === undefined ? {} : { importId: ids.id };
        const prepared = hasPdfHeader(input.bytes)
          ? await preparePdfImport({
              ...input,
              ...importId,
              ...(ids === undefined ? {} : { idSeed: ids.idSeed }),
            })
          : prepareDocxImport({
              ...input,
              withComments: true,
              ...importId,
              ...(ids === undefined ? {} : { uuid: seededUuid(ids.idSeed) }),
            });
        if (!prepared.ok) {
          if (prepared.code === "FILE_TOO_LARGE")
            return sendProblem(response, 413, "body_too_large");
          if (prepared.code === "MANIFEST_INVALID")
            return sendProblem(response, 422, "invalid_input");
          if (prepared.code === "pdf_no_text_layer")
            return sendProblem(response, 422, "pdf_no_text_layer");
          if (prepared.code === "PDF_BUSY") return sendProblem(response, 503, "unavailable");
          return sendProblem(response, 422, "invalid_document");
        }
        const { preview } = prepared;
        const stored = await imports.prepare(token, {
          documentId,
          importId: preview.importId,
          manifest: preview.manifestText,
          manifestSha256: preview.manifestSha256,
          fileName: preview.fileName,
          once: ids !== undefined,
          // M8 v1: only the server reader knows the complete order before the editor
          // drops empty paragraphs and assigns its own IDs. Never take IDs from the upload request.
          ...(ids === undefined
            ? {}
            : { previewNodeIds: preview.content.nodes.map((node) => node.id) }),
        });
        if (stored.status === "not_allowed")
          return sendProblem(response, 403, "import_not_allowed");
        if (stored.status !== "prepared") return refusalOf(response, stored.status, "not_found");
        return sendJson(response, 201, {
          importId: preview.importId,
          manifestSha256: preview.manifestSha256,
          source: "import",
          evidenceKind: "imported",
          fileFormat: preview.manifest.fileFormat,
          content: preview.content,
          traces: preview.manifest.fileFormat === "docx" ? preview.manifest.traces : [],
          // ED-POB-36-SRV: for the student who sent the file, in this answer alone. The stored
          // manifest has none; a PDF has none to read.
          ...("comments" in preview ? commentFields(preview.comments) : {}),
          rawByteLength: preview.rawByteLength,
          fileName: preview.fileName,
          ...pendingFields(stored),
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), POST_CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/**
 * POST /api/v1/works/{documentId}/imports/preview (work.imports.preview.post,
 * UVOZ-DOCX-FUSNOTE-SRV): the same edge and gate as work.imports.post, then
 * the DOCX read as document v4 with manifest v2 and what was left out.
 * Nothing is stored; only the gate is asked, so another's work is 404 and a
 * work that takes no import 403 before any byte of the file is read.
 */
export function createImportPreviewRoute(
  imports: Imports,
  sizes: ImportSizeLimiter = CEILING_IMPORT_SIZE_LIMITER,
): Route {
  return previewRoute(PREVIEW_CONTRACT, imports, sizes);
}

/**
 * POST /api/v1/works/{documentId}/imports/preview-images
 * (work.imports.preview-images.post, UVOZ-SLIKA-SRV): the same review, and the pictures of the
 * DOCX stored as attachments of the work come back as image blocks. Without a store (no
 * attachment storage in this process) every picture stays counted as left out.
 */
export function createImportPreviewImagesRoute(
  imports: Imports,
  images?: ImportImageStore,
  sizes: ImportSizeLimiter = CEILING_IMPORT_SIZE_LIMITER,
): Route {
  return previewRoute(PREVIEW_IMAGES_CONTRACT, imports, sizes, images);
}

/**
 * POST /api/v1/works/{documentId}/imports/preview-lists (work.imports.preview-lists.post,
 * ED-POB-120-SRV): the review with pictures as document v5 with the lists of the DOCX.
 */
export function createImportPreviewListsRoute(
  imports: Imports,
  images?: ImportImageStore,
  sizes: ImportSizeLimiter = CEILING_IMPORT_SIZE_LIMITER,
): Route {
  return previewRoute(PREVIEW_LISTS_CONTRACT, imports, sizes, images, true);
}

/**
 * POST /api/v1/works/{documentId}/imports/review (work.imports.review.post,
 * UVOZ-PREGLED-BEZ-SLIKA-SRV): the review with lists before the student decides. It has no
 * picture store, so nothing is written and every picture is counted as left out.
 */
export function createImportReviewRoute(
  imports: Imports,
  sizes: ImportSizeLimiter = CEILING_IMPORT_SIZE_LIMITER,
): Route {
  return previewRoute(REVIEW_CONTRACT, imports, sizes, undefined, true);
}

/** POST .../imports/review-full (work.imports.review-full.post): the review with the whole form. */
export function createImportReviewFullRoute(
  imports: Imports,
  sizes: ImportSizeLimiter = CEILING_IMPORT_SIZE_LIMITER,
): Route {
  return previewRoute(REVIEW_FULL_CONTRACT, imports, sizes, undefined, true, true);
}

/** POST .../imports/preview-full (work.imports.preview-full.post): the same, pictures stored. */
export function createImportPreviewFullRoute(
  imports: Imports,
  images?: ImportImageStore,
  sizes: ImportSizeLimiter = CEILING_IMPORT_SIZE_LIMITER,
): Route {
  return previewRoute(PREVIEW_FULL_CONTRACT, imports, sizes, images, true, true);
}

/**
 * POST .../imports/review-cited (work.imports.review-cited.post, ED-POB-34-SRV): the whole form
 * with the Zotero and Mendeley citations of the DOCX as citations and their sources.
 */
export function createImportReviewCitedRoute(
  imports: Imports,
  sizes: ImportSizeLimiter = CEILING_IMPORT_SIZE_LIMITER,
): Route {
  return previewRoute(REVIEW_CITED_CONTRACT, imports, sizes, undefined, true, true, true);
}

/** POST .../imports/preview-cited (work.imports.preview-cited.post): the same, pictures stored. */
export function createImportPreviewCitedRoute(
  imports: Imports,
  images?: ImportImageStore,
  sizes: ImportSizeLimiter = CEILING_IMPORT_SIZE_LIMITER,
): Route {
  return previewRoute(PREVIEW_CITED_CONTRACT, imports, sizes, images, true, true, true);
}

/**
 * POST .../imports/review-file (work.imports.review-file.post, ED-POB-101-SRV, ED-POB-121-SRV):
 * as review-cited, with the line breaks, tabs, tab stops and horizontal rules of the file.
 */
export function createImportReviewFileRoute(
  imports: Imports,
  sizes: ImportSizeLimiter = CEILING_IMPORT_SIZE_LIMITER,
): Route {
  return previewRoute(REVIEW_FILE_CONTRACT, imports, sizes, undefined, true, true, true, true);
}

/** POST .../imports/preview-file (work.imports.preview-file.post): the same, pictures stored. */
export function createImportPreviewFileRoute(
  imports: Imports,
  images?: ImportImageStore,
  sizes: ImportSizeLimiter = CEILING_IMPORT_SIZE_LIMITER,
): Route {
  return previewRoute(PREVIEW_FILE_CONTRACT, imports, sizes, images, true, true, true, true);
}

/** POST .../imports/review-odt (work.imports.review-odt.post, ED-POB-114-SRV): an ODT, nothing kept. */
export function createImportReviewOdtRoute(
  imports: Imports,
  sizes: ImportSizeLimiter = CEILING_IMPORT_SIZE_LIMITER,
): Route {
  return previewRoute(REVIEW_ODT_CONTRACT, imports, sizes, undefined, true, true, true, true);
}

/**
 * POST /api/v1/works/{documentId}/imports/file (work.imports.file.post, ED-POB-62-SRV): as
 * preview-file, then the import is prepared for work.imports.confirm.post as by work.imports.post.
 */
export function createImportFileRoute(
  imports: Imports,
  images?: ImportImageStore,
  sizes: ImportSizeLimiter = CEILING_IMPORT_SIZE_LIMITER,
): Route {
  return previewRoute(FILE_CONTRACT, imports, sizes, images, true, true, true, true);
}

function previewRoute(
  contract: typeof PREVIEW_CONTRACT | typeof REVIEW_CONTRACT,
  imports: Imports,
  sizes: ImportSizeLimiter,
  images?: ImportImageStore,
  withLists = false,
  full = false,
  cited = false,
  lines = false,
): Route {
  return {
    contract,
    async handle(request, response, params) {
      const received = await receiveFile(contract, request, response, params);
      if (!received) return;
      const { token, documentId, bytes, fileName, requestKey, citations } = received;
      try {
        const gate = await imports.gate(token, documentId);
        if (gate.status === "not_allowed") return sendProblem(response, 403, "import_not_allowed");
        if (gate.status !== "allowed") return refusalOf(response, gate.status, "not_found");
        if (await refusedBySize(sizes, response, token, documentId, bytes.length)) return;
        const input = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        // One format per route; any other file is a reader refusal.
        const format = contract === REVIEW_ODT_CONTRACT ? "odt" : "docx";
        if (importFormatOf(input) !== format) return sendProblem(response, 422, "invalid_document");
        const fail = (
          code: Exclude<ReturnType<typeof prepareDocxImportV4>, { ok: true }>["code"],
        ) => {
          if (code === "FILE_TOO_LARGE") return sendProblem(response, 413, "body_too_large");
          if (code === "MANIFEST_INVALID") return sendProblem(response, 422, "invalid_input");
          return sendProblem(response, 422, "invalid_document");
        };
        // ARH-S9b: as in createImportPostRoute; each reading of the file draws the same ids again.
        const ids =
          requestKey === undefined ? undefined : requestIds([contract.id, documentId], requestKey);
        const keyed = () =>
          ids === undefined ? {} : { importId: ids.id, uuid: seededUuid(ids.idSeed) };
        const input4 = {
          bytes: input,
          documentId,
          fileName,
          limits: IMPORT_READ_LIMITS,
          withImages: images !== undefined,
          withLists,
          full,
          cited: cited && citations,
          lines,
        };
        let prepared =
          format === "odt"
            ? prepareOdtImportV5(input4)
            : prepareDocxImportV4({ ...input4, ...keyed() });
        if (!prepared.ok) return fail(prepared.code);
        // UVOZ-SLIKA: the pictures of the file become attachments of the work (the same path,
        // checks and bounds as an upload), then the file is read again with their ids. A picture
        // the store does not take stays left out and is counted as before.
        if (images !== undefined && prepared.preview.images.length > 0) {
          const attached = new Map<string, ImageAttachment>();
          for (const image of prepared.preview.images) {
            const stored = await images(token, documentId, image.bytes);
            if (stored !== null) attached.set(image.sha256, stored);
          }
          if (attached.size > 0) {
            prepared = prepareDocxImportV4({ ...input4, ...keyed(), attached });
            if (!prepared.ok) return fail(prepared.code);
          }
        }
        const { preview } = prepared;
        const stored =
          contract === FILE_CONTRACT
            ? await imports.prepare(token, {
                documentId,
                importId: preview.importId,
                manifest: preview.manifestText,
                manifestSha256: preview.manifestSha256,
                fileName: preview.fileName,
                once: ids !== undefined,
                ...(ids === undefined
                  ? {}
                  : { previewNodeIds: preview.content.nodes.map((node) => node.id) }),
              })
            : undefined;
        if (stored?.status === "not_allowed")
          return sendProblem(response, 403, "import_not_allowed");
        if (stored !== undefined && stored.status !== "prepared")
          return refusalOf(response, stored.status, "not_found");
        return sendJson(response, stored === undefined ? 200 : 201, {
          importId: preview.importId,
          manifestSha256: preview.manifestSha256,
          source: "import",
          evidenceKind: "imported",
          fileFormat: format,
          content: preview.content,
          traces: preview.traces,
          omitted: preview.omitted,
          // Only the review publishes it: the other previews have a closed answer without it.
          ...(full || contract === REVIEW_CONTRACT
            ? { formattingOmitted: preview.formattingOmitted }
            : {}),
          // Only the student who sent the file gets them, in this answer alone: nothing stores them.
          ...(withLists ? commentFields(preview.comments) : {}),
          rawByteLength: preview.rawByteLength,
          fileName: preview.fileName,
          ...(stored === undefined ? {} : pendingFields(stored)),
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

export function createImportConfirmRoute(imports: Imports): Route {
  return {
    contract: CONFIRM_CONTRACT,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const documentId = workIdFromPath(params?.documentId ?? "");
      const importId = params?.importId ?? "";
      if (documentId === null || !isWorkId(documentId) || !UUID_V4.test(importId)) {
        return refuse(response, 404, "import_not_found");
      }
      if (!isJson(request.headersDistinct["content-type"])) {
        return refuse(response, 415, "unsupported_media_type");
      }
      const raw = await readBodyWithLimit(
        request,
        CONFIRM_CONTRACT.request.maxBodyBytes!,
        BODY_TIMEOUT_MS,
      );
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(CONFIRM_BODY, json.value))
        return sendProblem(response, 422, "invalid_input");
      const body = json.value as { importId: string; manifestSha256: string };
      if (body.importId !== importId) return sendProblem(response, 422, "invalid_input");
      try {
        const answer = await imports.confirm(token, documentId, importId, body.manifestSha256);
        if (answer.status === "confirmed" || answer.status === "already-confirmed") {
          return sendJson(response, 200, { importId, eventId: answer.eventId });
        }
        if (answer.status === "rejected") {
          const spec = IMPORT_CONFIRM_ERRORS.find((entry) => entry.reason === answer.code);
          if (spec === undefined) return sendProblem(response, 503, "unavailable");
          return sendProblem(response, spec.status, spec.code);
        }
        return refusalOf(response, answer.status, "import_not_found");
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CONFIRM_CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/**
 * GET /api/v1/works/{documentId}/imports (work.imports.get, SRV-F4-PM2-R14-SRV):
 * the metadata of the imports of a work, for its student owner and a teacher of
 * its assignment. The database decides who may; a work that is not the caller's
 * or not there is 404, as everywhere (C-23). No file or content is read.
 */
export function createImportListRoute(imports: Imports): Route {
  return {
    contract: LIST_CONTRACT,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const documentId = workIdFromPath(params?.documentId ?? "");
      if (documentId === null || !isWorkId(documentId)) return refuse(response, 404, "not_found");
      try {
        const answer = await imports.list(token, documentId);
        if (answer.status === "listed") {
          return sendJson(response, 200, { imports: answer.imports });
        }
        return refusalOf(response, answer.status, "not_found");
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), LIST_CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

const STUDIO_POST = find("work.imports.studio.post");
const STUDIO_GET = find("work.imports.studio.get");

function createStudioRoutes(
  imports: Imports,
  sizes: ImportSizeLimiter,
  withActor: WithActor,
): Route[] {
  const studio = createStudioImports(withActor);
  return [
    {
      contract: STUDIO_POST,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null || !isWorkId(documentId)) return refuse(response, 404, "not_found");
        if (!isJson(request.headersDistinct["content-type"]))
          return refuse(response, 415, "unsupported_media_type");
        const raw = await readBodyWithLimit(
          request,
          STUDIO_POST.request.maxBodyBytes!,
          BODY_TIMEOUT_MS,
        );
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        if (!Value.Check(STUDIO_POST.request.body!, json.value))
          return sendProblem(response, 422, "invalid_input");
        const { fileBase64, packageHash } = json.value as {
          fileBase64: string;
          packageHash: string;
        };
        const gate = await imports.gate(token, documentId);
        if (gate.status === "not_allowed") return sendProblem(response, 403, "import_not_allowed");
        if (gate.status !== "allowed") return refusalOf(response, gate.status, "not_found");
        const bytes = Buffer.from(fileBase64, "base64");
        if (bytes.toString("base64") !== fileBase64)
          return sendProblem(response, 422, "invalid_input");
        if (await refusedBySize(sizes, response, token, documentId, bytes.length)) return;
        const meta = inspectStudio(bytes, packageHash, (png) => withoutMetadata(png, "image/png"));
        if (!meta) return sendProblem(response, 422, "invalid_document");
        const answer = await studio.confirm(token, documentId, JSON.stringify(meta), (value) => {
          if (!Value.Check(STUDIO_POST.responses[0]!.body!, value)) return false;
          const receipt = value as {
            packageHash: string;
            acceptedIds: string[];
            skippedIds: string[];
          };
          const ids = [...receipt.acceptedIds, ...receipt.skippedIds];
          const unique = new Set(ids);
          return (
            receipt.packageHash === packageHash &&
            ids.length === meta.blocks.length &&
            unique.size === ids.length &&
            meta.blocks.every((b) => unique.has(b.blockId))
          );
        });
        if (answer.status === "not_allowed")
          return sendProblem(response, 403, "import_not_allowed");
        if (answer.status === "ok") return sendJson(response, 200, answer.value);
        return refusalOf(response, answer.status, "not_found");
      },
    },
    {
      contract: STUDIO_GET,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        const blockId = params?.blockId ?? "";
        if (documentId === null || !isWorkId(documentId) || !/^blk_[a-f0-9]{32}$/u.test(blockId))
          return refuse(response, 404, "not_found");
        const answer = await studio.read(
          token,
          documentId,
          blockId,
          (value) =>
            Value.Check(STUDIO_GET.responses[0]!.body!, value) &&
            (value as { blockId: string }).blockId === blockId,
        );
        if (answer.status === "ok") return sendJson(response, 200, answer.value);
        if (answer.status === "invalid" || answer.status === "not_allowed")
          return sendProblem(response, 404, "not_found");
        return refusalOf(response, answer.status, "not_found");
      },
    },
  ];
}

/** The import routes over main's application withActor, with the faculties' size limits. */
export function createImportRoutesFor(
  main: { withActor: WithActor },
  sizes: ImportSizeLimiter = createImportSizeLimiterFor(main),
  images?: ImportImageStore,
): Route[] {
  const imports = createImports(main.withActor);
  return [
    createImportPostRoute(imports, sizes),
    createImportConfirmRoute(imports),
    createImportListRoute(imports),
    createImportPreviewRoute(imports, sizes),
    createImportPreviewImagesRoute(imports, images, sizes),
    createImportPreviewListsRoute(imports, images, sizes),
    createImportReviewRoute(imports, sizes),
    createImportReviewFullRoute(imports, sizes),
    createImportPreviewFullRoute(imports, images, sizes),
    createImportReviewCitedRoute(imports, sizes),
    createImportPreviewCitedRoute(imports, images, sizes),
    createImportReviewFileRoute(imports, sizes),
    createImportPreviewFileRoute(imports, images, sizes),
    createImportReviewOdtRoute(imports, sizes),
    createImportFileRoute(imports, images, sizes),
    ...createStudioRoutes(imports, sizes, main.withActor),
  ];
}

export {
  createMilestoneVersionCompareRoute,
  createMilestoneVersionConfirmRoute,
  createMilestoneVersionFileFactsRoute,
  createMilestoneVersionListRoute,
  createMilestoneVersionPostRoute,
  createMilestoneVersionRoutesFor,
  createMilestoneVersionShareRoute,
  readVersion,
} from "./milestone-versions.ts";
export {
  CEILING_IMPORT_SIZE_LIMITER,
  createImportSizeLimiter,
  createImportSizeLimiterFor,
  readImportSizeSettingFile,
  type ImportSizeLimiter,
} from "./size-limits.ts";
