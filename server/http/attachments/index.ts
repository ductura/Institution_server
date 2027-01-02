import { Value } from "@sinclair/typebox/value";

import {
  workAttachmentBlurPost,
  workAttachmentBlursGet,
  workAttachmentOriginsGet,
  workAttachmentGet,
  workAttachmentPost,
  workAttachmentSvgGet,
  workAttachmentSvgPost,
  workAttachmentsUsageGet,
  workIdFromPath,
} from "../../contracts/index.ts";
import { checkSession, liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  type Databases,
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  type Route,
  sendJson,
  sendProblem,
} from "../index.ts";

import type { ExportImageFile } from "../../downloads/index.ts";
import { checkImportSize } from "../../import/index.ts";
import {
  CEILING_IMPORT_SIZE_LIMITER,
  createImportSizeLimiterFor,
  type ImportSizeLimiter,
} from "../import/index.ts";

import { createAttachments } from "./service.ts";
import { attachmentStorage } from "./storage.ts";

export { type AttachmentStorage, attachmentStorage } from "./storage.ts";

// SRV-SLIKA: the same reading of an uploaded image for the profile photo.
export { imageDetails } from "./image.ts";
export { withoutMetadata } from "./metadata.ts";
export { jpegTooLarge } from "./image.ts";

const BODY_TIMEOUT_MS = 10_000;
const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const REFUSALS = new Map<string, number>([
  ["unauthorized", 401],
  ["not_found", 404],
  ["invalid_input", 422],
  ["body_too_large", 413],
  ["unavailable", 503],
]);

type Attachments = ReturnType<typeof createAttachments>;
type Upload = (
  attachments: Attachments,
  token: string,
  assignmentId: string,
  body: unknown,
) => Promise<{ status: "ok"; body: unknown } | { status: string }>;
type Read = (
  attachments: Attachments,
  token: string,
  id: string,
) => Promise<{ status: "ok"; body: unknown } | { status: string }>;

/** A bound checked before `upload`: the body fits, the bound is unknown, or it is over. */
type Limit = (
  token: string,
  assignmentId: string,
  body: unknown,
) => Promise<"ok" | "unavailable" | "too_large">;

/** POST of one image, or of the link of a blurred copy: the session, the work in the path, JSON within the bound, then `upload`. */
function uploadRoute(
  contract:
    typeof workAttachmentPost | typeof workAttachmentSvgPost | typeof workAttachmentBlurPost,
  attachments: Attachments,
  actors: Databases["main"]["actorReader"],
  upload: Upload,
  limit?: Limit,
): Route {
  return {
    contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      const session = await checkSession(token, actors, { live: true });
      if (!session.ok) {
        return session.refusal === "unauthenticated"
          ? refuse(response, 401, "unauthorized")
          : refuse(response, 503, "unavailable");
      }
      const assignmentId = workIdFromPath(params?.assignmentId ?? "");
      if (assignmentId === null || !Value.Check(contract.request.params, { assignmentId })) {
        return refuse(response, 404, "not_found");
      }
      const types = request.headersDistinct["content-type"];
      if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
        return refuse(response, 415, "unsupported_media_type");
      }
      const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes, BODY_TIMEOUT_MS);
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(contract.request.body, json.value))
        return sendProblem(response, 422, "invalid_input");
      try {
        if (limit !== undefined) {
          const verdict = await limit(session.token, assignmentId, json.value);
          if (verdict === "unavailable") return sendProblem(response, 503, "unavailable");
          if (verdict === "too_large") return sendProblem(response, 413, "body_too_large");
        }
        const result = await upload(attachments, session.token, assignmentId, json.value);
        if (result.status !== "ok")
          return sendProblem(response, REFUSALS.get(result.status) ?? 500, result.status);
        sendJson(response, 200, "body" in result ? result.body : undefined);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** GET of one image, or of what a work holds: the session cookie, the id in the path, then `read`. */
function readRoute(
  contract:
    | typeof workAttachmentGet
    | typeof workAttachmentSvgGet
    | typeof workAttachmentsUsageGet
    | typeof workAttachmentBlursGet
    | typeof workAttachmentOriginsGet,
  attachments: Attachments,
  param: "attachmentId" | "assignmentId",
  read: Read,
): Route {
  return {
    contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const id = workIdFromPath(params?.[param] ?? "");
      if (id === null || !Value.Check(contract.request.params, { [param]: id })) {
        return sendProblem(response, 404, "not_found");
      }
      try {
        const result = await read(attachments, token, id);
        if (result.status !== "ok")
          return sendProblem(response, REFUSALS.get(result.status) ?? 500, result.status);
        sendJson(response, 200, "body" in result ? result.body : undefined);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}

export function createAttachmentRoutes(
  attachments: Attachments,
  actors: Databases["main"]["actorReader"],
  sizes: ImportSizeLimiter = CEILING_IMPORT_SIZE_LIMITER,
): Route[] {
  return [
    uploadRoute(
      workAttachmentPost,
      attachments,
      actors,
      (a, token, work, body) =>
        a.upload(token, work, (body as { imageBase64: string }).imageBase64),
      // UVOZ-VECI-PROJEKTNI-SRV: the faculty's image limit for the work type, never
      // above the 5 MiB ceiling; exactly the limit passes, one byte more is 413.
      async (token, work, body) => {
        const limit = await sizes.forImage(token, work);
        if (limit === "unavailable") return "unavailable";
        const byteLength = Buffer.byteLength(
          (body as { imageBase64: string }).imageBase64,
          "base64",
        );
        return checkImportSize(byteLength, limit).ok ? "ok" : "too_large";
      },
    ),
    readRoute(workAttachmentGet, attachments, "attachmentId", (a, token, id) => a.read(token, id)),
    // SLIKA-SVG-SRV: an SVG is sanitized before it is stored; its own two routes. The
    // faculty's image limit for the work type holds for it too, on the sanitized bytes
    // (what is stored), and never above the SVG bound of 512 KiB.
    uploadRoute(workAttachmentSvgPost, attachments, actors, async (a, token, work, body) => {
      const limit = await sizes.forImage(token, work);
      if (limit === "unavailable") return { status: "unavailable" };
      return a.uploadSvg(token, work, (body as { svgBase64: string }).svgBase64, limit.maxBytes);
    }),
    readRoute(workAttachmentSvgGet, attachments, "attachmentId", (a, token, id) =>
      a.readSvg(token, id),
    ),
    // SL-1: how much of the bound of a work its images take.
    readRoute(workAttachmentsUsageGet, attachments, "assignmentId", (a, token, id) =>
      a.usage(token, id),
    ),
    // ED-POB-142-SRV: the student's blurred copies of their own pictures.
    uploadRoute(workAttachmentBlurPost, attachments, actors, (a, token, work, body) =>
      a.addBlur(token, work, body as Parameters<Attachments["addBlur"]>[2]),
    ),
    readRoute(workAttachmentBlursGet, attachments, "assignmentId", (a, token, id) =>
      a.blurs(token, id),
    ),
    // TEH-88: what the files of the student's own pictures said about themselves.
    readRoute(workAttachmentOriginsGet, attachments, "assignmentId", (a, token, id) =>
      a.origins(token, id),
    ),
  ];
}

export function createAttachmentRoutesFor(
  main: Pick<Databases["main"], "withActor" | "actorReader">,
  env: NodeJS.ProcessEnv,
  root: string,
): Route[] {
  return createAttachmentRoutes(
    createAttachments(main.withActor, attachmentStorage(env, root)),
    main.actorReader,
    createImportSizeLimiterFor(main),
  );
}

/**
 * The bytes of one stored image the caller may read (the slides export, SRV-V13-RUTA-IZVOZ):
 * the same relation check and the same byte and hash check as GET of one attachment.
 * A refusal, a missing or an unreadable record is null; a store that fails throws. A blurred copy
 * sent in place of the picture comes with its own recorded hash (ED-POB-142-SRV).
 */
export function createAttachmentBytesReaderFor(
  main: Pick<Databases["main"], "withActor">,
  env: NodeJS.ProcessEnv,
  root: string,
): (token: string, attachmentId: string) => Promise<ExportImageFile | null> {
  const attachments = createAttachments(main.withActor, attachmentStorage(env, root));
  return async (token, attachmentId) => {
    const result = await attachments.read(token, attachmentId);
    if (result.status !== "ok") return null;
    const bytes = Buffer.from(result.body.imageBase64, "base64");
    // The text names the picture the copy replaces, so the hash of the copy goes along.
    return result.body.blurred ? { bytes, servedSha256: result.body.attachmentSha256 } : { bytes };
  };
}

/**
 * UVOZ-SLIKA: stores one picture of an imported DOCX as an attachment of the work (given by its document id, resolved to its assignment here), through the
 * same service, checks and quotas as the upload route (PNG or JPEG, metadata removed, the
 * relation to the work checked by the RPC). A refusal (another's work, a bound, a picture the
 * service does not take) is null, so the picture stays left out; a store that fails throws.
 */
export type ImportImageStore = (
  token: string,
  documentId: string,
  image: Uint8Array,
) => Promise<{ readonly attachmentId: string; readonly attachmentSha256: string } | null>;

export function createImportImageStoreFor(
  main: Pick<Databases["main"], "withActor">,
  env: NodeJS.ProcessEnv,
  root: string,
): ImportImageStore {
  const attachments = createAttachments(main.withActor, attachmentStorage(env, root));
  return async (token, documentId, image) => {
    // Attachments belong to the assignment, a work is named by its document id.
    const assignmentId = await attachments.assignmentOfWork(token, documentId);
    if (assignmentId === null) return null;
    const result = await attachments.upload(
      token,
      assignmentId,
      Buffer.from(image).toString("base64"),
    );
    return result.status === "ok"
      ? {
          attachmentId: result.body.attachmentId,
          attachmentSha256: result.body.attachmentSha256,
        }
      : null;
  };
}
