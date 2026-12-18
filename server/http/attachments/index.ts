import { Value } from "@sinclair/typebox/value";

import {
  workAttachmentGet,
  workAttachmentPost,
  workAttachmentSvgGet,
  workAttachmentSvgPost,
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
  attachmentId: string,
) => Promise<{ status: "ok"; body: unknown } | { status: string }>;

/** POST of one image: the session, the work in the path, JSON within the bound, then `upload`. */
function uploadRoute(
  contract: typeof workAttachmentPost | typeof workAttachmentSvgPost,
  attachments: Attachments,
  actors: Databases["main"]["actorReader"],
  upload: Upload,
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

/** GET of one image: the session cookie, the id in the path, then `read`. */
function readRoute(
  contract: typeof workAttachmentGet | typeof workAttachmentSvgGet,
  attachments: Attachments,
  read: Read,
): Route {
  return {
    contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const attachmentId = workIdFromPath(params?.attachmentId ?? "");
      if (attachmentId === null || !Value.Check(contract.request.params, { attachmentId })) {
        return sendProblem(response, 404, "not_found");
      }
      try {
        const result = await read(attachments, token, attachmentId);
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
): Route[] {
  return [
    uploadRoute(workAttachmentPost, attachments, actors, (a, token, work, body) =>
      a.upload(token, work, (body as { imageBase64: string }).imageBase64),
    ),
    readRoute(workAttachmentGet, attachments, (a, token, id) => a.read(token, id)),
    // SLIKA-SVG-SRV: an SVG is sanitized before it is stored; its own two routes.
    uploadRoute(workAttachmentSvgPost, attachments, actors, (a, token, work, body) =>
      a.uploadSvg(token, work, (body as { svgBase64: string }).svgBase64),
    ),
    readRoute(workAttachmentSvgGet, attachments, (a, token, id) => a.readSvg(token, id)),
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
