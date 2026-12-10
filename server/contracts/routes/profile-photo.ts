import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// SRV-SLIKA: the signed-in person's own profile photo, for every role
// (docs/contracts/profile-photo-v1.md). WEB shows it as the face of the avatar
// menu (SideShellPerson.photo = photo.url) and keeps the initials without it.
// Only the person reads, replaces and removes it: no route names another
// account, so nobody else can reach it, whatever the role. The image is PNG
// or JPEG, at most 2 MiB and 4096 pixels a side; the server reads its type and
// size from the bytes and drops the location and other metadata before it
// keeps them (migration 20261221910000, identity.profile_photo). Its address
// carries its SHA-256, so a cached copy never changes.

/** The largest photo in bytes (2 MiB); the table refuses more. */
export const PROFILE_PHOTO_MAX_BYTES = 2 * 1024 * 1024;
/** The largest width or height in pixels; the table refuses more. */
export const PROFILE_PHOTO_MAX_PIXELS = 4096;
/** The longest standard Base64 of the largest photo. */
export const PROFILE_PHOTO_MAX_BASE64 = 4 * Math.ceil(PROFILE_PHOTO_MAX_BYTES / 3);
/** The body limit of the PUT: the Base64 and the JSON around it. */
export const PROFILE_PHOTO_MAX_BODY_BYTES = PROFILE_PHOTO_MAX_BASE64 + 64;
/** Where the bytes are: this path and the SHA-256, which is the version. */
export const PROFILE_PHOTO_PATH = "/api/v1/me/profile-photo/";

const SHA256 = Type.String({ pattern: "^[0-9a-f]{64}$" });
const Pixels = Type.Integer({ minimum: 1, maximum: PROFILE_PHOTO_MAX_PIXELS });

/** The stored photo without its bytes: where to fetch them and what they are. */
export const ProfilePhoto = closed({
  /** /api/v1/me/profile-photo/{hash}: the hash is the version. */
  url: Type.String({ pattern: "^/api/v1/me/profile-photo/[0-9a-f]{64}$" }),
  mediaType: Type.Union([Type.Literal("image/png"), Type.Literal("image/jpeg")]),
  width: Pixels,
  height: Pixels,
  sha256: SHA256,
  bytes: Type.Integer({ minimum: 1, maximum: PROFILE_PHOTO_MAX_BYTES }),
  updatedAt: Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" }),
});
export type ProfilePhoto = Static<typeof ProfilePhoto>;

const OWN =
  "Only the signed-in person's own photo: no route names another account, so nobody else reads, replaces or removes it, whatever the role.";

export const profilePhotoGet = defineRoute({
  id: "me.profile-photo.get",
  method: "GET",
  path: "/api/v1/me/profile-photo",
  inventory: "app/api/me/profile-photo/route.ts",
  access: "signed_in",
  summary: `The signed-in person's profile photo (SRV-SLIKA), for every role: {photo: {url, mediaType, width, height, sha256, bytes, updatedAt}} without the bytes, or {photo: null} when there is none, and WEB keeps the initials. url names the bytes by their SHA-256. No query. ${OWN}`,
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the photo, or null",
      body: closed({ photo: Type.Union([ProfilePhoto, Type.Null()]) }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(422, "invalid_input"), error(503, "unavailable")],
});

export const profilePhotoImageGet = defineRoute({
  id: "me.profile-photo-image.get",
  method: "GET",
  path: "/api/v1/me/profile-photo/{hash}",
  inventory: "app/api/me/profile-photo/[hash]/route.ts",
  access: "signed_in",
  summary: `The bytes of the signed-in person's profile photo, image/png or image/jpeg, with X-Content-Type-Options: nosniff, an ETag of the SHA-256 and Cache-Control: private, max-age=31536000, immutable. hash is the current SHA-256 in lowercase hex; an old or malformed hash, another person's hash and a person without a photo are 404. ${OWN}`,
  request: { params: closed({ hash: Type.String({ minLength: 1, maxLength: 64 }) }) },
  responses: [
    {
      status: 200,
      description: "the photo bytes",
      contentType: ["image/png", "image/jpeg"],
      headers: ["cache-control", "etag", "x-content-type-options"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const profilePhotoPut = defineRoute({
  id: "me.profile-photo.put",
  method: "PUT",
  path: "/api/v1/me/profile-photo",
  inventory: "app/api/me/profile-photo/route.ts",
  access: "signed_in",
  summary: `Replaces the signed-in person's profile photo with exactly {imageBase64}, sent as application/json: a PNG or JPEG in standard Base64, at most ${PROFILE_PHOTO_MAX_BYTES} bytes and ${PROFILE_PHOTO_MAX_PIXELS} pixels a side. The server reads the type and size from the bytes, never from the client; any other type (SVG, WebP, GIF, HTML ...), bytes it cannot read as a whole PNG or JPEG and a size over ${PROFILE_PHOTO_MAX_PIXELS} pixels are 422 invalid_input, more bytes 413 body_too_large. The location and other metadata (Exif, XMP, comments, PNG text) are dropped before the bytes are kept, hashed and answered. Answers the stored photo as me.profile-photo.get gives it. ${OWN}`,
  request: {
    contentType: "application/json",
    maxBodyBytes: PROFILE_PHOTO_MAX_BODY_BYTES,
    body: closed({
      imageBase64: Type.String({
        minLength: 4,
        maxLength: PROFILE_PHOTO_MAX_BASE64,
        pattern: "^[A-Za-z0-9+/]+={0,2}$",
      }),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the stored photo",
      body: closed({ photo: ProfilePhoto }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const profilePhotoDelete = defineRoute({
  id: "me.profile-photo.delete",
  method: "DELETE",
  path: "/api/v1/me/profile-photo",
  inventory: "app/api/me/profile-photo/route.ts",
  access: "signed_in",
  summary: `Removes the signed-in person's profile photo; WEB then shows the initials. Removing when there is none is 204 as well. The old address is 404 from then on. ${OWN}`,
  request: {},
  responses: [{ status: 204, description: "removed" }],
  errors: [...MUTATION_GUARD, error(401, "unauthorized"), error(503, "unavailable")],
});

export const profilePhotoRoutes = [
  profilePhotoGet,
  profilePhotoImageGet,
  profilePhotoPut,
  profilePhotoDelete,
] as const;
