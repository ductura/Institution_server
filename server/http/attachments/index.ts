import { Value } from "@sinclair/typebox/value";

import { workAttachmentGet, workAttachmentPost, workIdFromPath } from "../../contracts/index.ts";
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
]);

export function createAttachmentRoutes(
  attachments: ReturnType<typeof createAttachments>,
  actors: Databases["main"]["actorReader"],
  sizes: ImportSizeLimiter = CEILING_IMPORT_SIZE_LIMITER,
): Route[] {
  const post: Route = {
    contract: workAttachmentPost,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      const session = await checkSession(token, actors, { live: true });
      if (!session.ok) {
        return session.refusal === "unauthenticated"
          ? refuse(response, 401, "unauthorized")
          : refuse(response, 503, "unavailable");
      }
      const assignmentId = workIdFromPath(params?.assignmentId ?? "");
      if (
        assignmentId === null ||
        !Value.Check(workAttachmentPost.request.params, { assignmentId })
      ) {
        return refuse(response, 404, "not_found");
      }
      const types = request.headersDistinct["content-type"];
      if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
        return refuse(response, 415, "unsupported_media_type");
      }
      const raw = await readBodyWithLimit(
        request,
        workAttachmentPost.request.maxBodyBytes,
        BODY_TIMEOUT_MS,
      );
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(workAttachmentPost.request.body, json.value))
        return sendProblem(response, 422, "invalid_input");
      try {
        // UVOZ-VECI-PROJEKTNI-SRV: the faculty's image limit for the work type, never
        // above the 5 MiB ceiling; exactly the limit passes, one byte more is 413.
        const limit = await sizes.forImage(session.token, assignmentId);
        if (limit === "unavailable") return sendProblem(response, 503, "unavailable");
        const byteLength = Buffer.byteLength(json.value.imageBase64, "base64");
        if (!checkImportSize(byteLength, limit).ok) {
          return sendProblem(response, 413, "body_too_large");
        }
        const result = await attachments.upload(
          session.token,
          assignmentId,
          json.value.imageBase64,
        );
        if (result.status !== "ok")
          return sendProblem(response, REFUSALS.get(result.status) ?? 500, result.status);
        sendJson(response, 200, result.body);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), workAttachmentPost.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
  const get: Route = {
    contract: workAttachmentGet,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const attachmentId = workIdFromPath(params?.attachmentId ?? "");
      if (
        attachmentId === null ||
        !Value.Check(workAttachmentGet.request.params, { attachmentId })
      ) {
        return sendProblem(response, 404, "not_found");
      }
      try {
        const result = await attachments.read(token, attachmentId);
        if (result.status !== "ok")
          return sendProblem(response, REFUSALS.get(result.status) ?? 500, result.status);
        sendJson(response, 200, result.body);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), workAttachmentGet.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
  return [post, get];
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
 * A refusal, a missing or an unreadable record is null; a store that fails throws.
 */
export function createAttachmentBytesReaderFor(
  main: Pick<Databases["main"], "withActor">,
  env: NodeJS.ProcessEnv,
  root: string,
): (token: string, attachmentId: string) => Promise<Uint8Array | null> {
  const attachments = createAttachments(main.withActor, attachmentStorage(env, root));
  return async (token, attachmentId) => {
    const result = await attachments.read(token, attachmentId);
    return result.status === "ok" ? Buffer.from(result.body.imageBase64, "base64") : null;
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
