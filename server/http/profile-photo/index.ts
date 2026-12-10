// SRV-SLIKA: the HTTP edge of the signed-in person's own profile photo over
// server/database/profile-photo, for every role.
//
//   GET    /api/v1/me/profile-photo          me.profile-photo.get
//   GET    /api/v1/me/profile-photo/{hash}   me.profile-photo-image.get
//   PUT    /api/v1/me/profile-photo          me.profile-photo.put
//   DELETE /api/v1/me/profile-photo          me.profile-photo.delete
//
// The person comes only from the session and the database keeps the row to
// its owner (forced RLS, migration 20261221910000); no route names another
// account. The PUT image is read from its bytes as a whole PNG or JPEG
// (server/http/attachments, the same reading as work attachments), bounded
// to 4096 pixels a side, and kept without its location and other metadata.
// The bytes are served only under their SHA-256, with their own type,
// nosniff and an immutable cache (the security layer adds a
// policy that runs nothing); any other hash
// is 404. The origin layer checks the PUT and the DELETE before they get here.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  PROFILE_PHOTO_MAX_BYTES,
  PROFILE_PHOTO_MAX_PIXELS,
  PROFILE_PHOTO_PATH,
  type ProfilePhoto,
  profilePhotoDelete,
  profilePhotoGet,
  profilePhotoImageGet,
  profilePhotoPut,
} from "../../contracts/index.ts";
import {
  createProfilePhotoStore,
  type ProfilePhotoPut,
  type ProfilePhotoStore,
  type StoredProfilePhoto,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";
import { imageDetails, withoutMetadata } from "../attachments/index.ts";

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

const BODY_TIMEOUT_MS = 10_000;
const IMMUTABLE = "private, max-age=31536000, immutable";
const HASH = /^[0-9a-f]{64}$/u;

const GET_BODY = profilePhotoGet.responses[0].body;
const PUT_BODY = profilePhotoPut.responses[0].body;
const PUT_INPUT = profilePhotoPut.request.body;

/** The wire shape of a stored photo. */
export function photoAnswer(stored: StoredProfilePhoto): ProfilePhoto {
  return {
    url: `${PROFILE_PHOTO_PATH}${stored.sha256}`,
    mediaType: stored.mediaType,
    width: stored.width,
    height: stored.height,
    sha256: stored.sha256,
    bytes: stored.bytes,
    updatedAt: stored.updatedAt,
  };
}

export type PhotoReading =
  | { readonly status: "ok"; readonly photo: ProfilePhotoPut }
  | { readonly status: "invalid_input" | "body_too_large" };

/**
 * The image of a PUT from its canonical standard Base64: a whole PNG or JPEG
 * of at most 2 MiB and 4096 pixels a side, without its metadata. The type and
 * size come from the bytes only. Never throws.
 */
export function readPhoto(imageBase64: string): PhotoReading {
  const received = Buffer.from(imageBase64, "base64");
  if (received.length > PROFILE_PHOTO_MAX_BYTES) return { status: "body_too_large" };
  // Only canonical Base64: Node would skip or pad what another reader refuses.
  if (received.toString("base64") !== imageBase64) return { status: "invalid_input" };
  const image = imageDetails(received);
  if (
    image === undefined ||
    image.pixelWidth > PROFILE_PHOTO_MAX_PIXELS ||
    image.pixelHeight > PROFILE_PHOTO_MAX_PIXELS
  ) {
    return { status: "invalid_input" };
  }
  // Only the image without location and other metadata is kept.
  const bytes = withoutMetadata(received, image.mediaType);
  const kept = bytes === undefined ? undefined : imageDetails(bytes);
  if (
    bytes === undefined ||
    kept?.mediaType !== image.mediaType ||
    kept.pixelWidth !== image.pixelWidth ||
    kept.pixelHeight !== image.pixelHeight
  ) {
    return { status: "invalid_input" };
  }
  return {
    status: "ok",
    photo: {
      mediaType: image.mediaType,
      bytes,
      width: image.pixelWidth,
      height: image.pixelHeight,
    },
  };
}

function hasQuery(url: string | undefined): boolean {
  const target = url ?? "";
  const at = target.indexOf("?");
  return at >= 0 && new URLSearchParams(target.slice(at + 1)).size > 0;
}

function unavailable(response: ServerResponse, id: string, error: unknown): void {
  reportServerError("route", error, requestIdOf(response), id);
  sendProblem(response, 503, "unavailable");
}

export type ProfilePhotoRoutesOptions = {
  readonly store: ProfilePhotoStore;
  /** Session activity for an accepted write (session/recordActivity). */
  readonly recordActivity?: (token: string) => Promise<unknown>;
};

export function createProfilePhotoRoutes({
  store,
  recordActivity: touch,
}: ProfilePhotoRoutesOptions): Route[] {
  const touched = (token: string): void => {
    if (touch !== undefined) void touch(token).catch(() => undefined);
  };

  const read: Route = {
    contract: profilePhotoGet,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      if (hasQuery(request.url)) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await store.read(token);
        if (result.status === "unauthorized") return sendProblem(response, 401, "unauthorized");
        const answer = { photo: result.photo === null ? null : photoAnswer(result.photo) };
        if (Value.Check(GET_BODY, answer)) return sendJson(response, 200, answer);
        unavailable(response, profilePhotoGet.id, new Error("answer outside the contract"));
      } catch (error) {
        unavailable(response, profilePhotoGet.id, error);
      }
    },
  };

  const image: Route = {
    contract: profilePhotoImageGet,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const hash = typeof params?.hash === "string" ? params.hash : "";
      try {
        const result = await store.bytes(token, HASH.test(hash) ? hash : "");
        if (result.status !== "ok") {
          return result.status === "unauthorized"
            ? sendProblem(response, 401, "unauthorized")
            : sendProblem(response, 404, "not_found");
        }
        response.writeHead(200, {
          "content-type": result.mediaType,
          "content-length": String(result.bytes.length),
          "cache-control": IMMUTABLE,
          etag: `"${hash}"`,
          "x-content-type-options": "nosniff",
        });
        response.end(result.bytes);
      } catch (error) {
        unavailable(response, profilePhotoImageGet.id, error);
      }
    },
  };

  const write: Route = {
    contract: profilePhotoPut,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const types = request.headersDistinct["content-type"];
      if (
        types?.length !== 1 ||
        types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
      ) {
        return refuse(response, 415, "unsupported_media_type");
      }
      const raw = await readBodyWithLimit(
        request,
        profilePhotoPut.request.maxBodyBytes,
        BODY_TIMEOUT_MS,
      );
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(PUT_INPUT, json.value)) return sendProblem(response, 422, "invalid_input");
      const reading = readPhoto(json.value.imageBase64);
      if (reading.status === "body_too_large") return sendProblem(response, 413, "body_too_large");
      if (reading.status !== "ok") return sendProblem(response, 422, "invalid_input");
      try {
        const outcome = await store.put(token, reading.photo);
        if (outcome.status !== "ok") {
          return outcome.status === "unauthorized"
            ? sendProblem(response, 401, "unauthorized")
            : sendProblem(response, 422, "invalid_input");
        }
        const answer = { photo: photoAnswer(outcome.photo) };
        if (!Value.Check(PUT_BODY, answer)) {
          return unavailable(
            response,
            profilePhotoPut.id,
            new Error("answer outside the contract"),
          );
        }
        sendJson(response, 200, answer);
        touched(token);
      } catch (error) {
        unavailable(response, profilePhotoPut.id, error);
      }
    },
  };

  const remove: Route = {
    contract: profilePhotoDelete,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      try {
        const outcome = await store.remove(token);
        if (outcome.status === "unauthorized") return sendProblem(response, 401, "unauthorized");
        response.writeHead(204, { "cache-control": "no-store" });
        response.end();
        touched(token);
      } catch (error) {
        unavailable(response, profilePhotoDelete.id, error);
      }
    },
  };

  return [read, image, write, remove];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createProfilePhotoRoutesFor(main: { withActor: WithActor }): Route[] {
  return createProfilePhotoRoutes({
    store: createProfilePhotoStore(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
