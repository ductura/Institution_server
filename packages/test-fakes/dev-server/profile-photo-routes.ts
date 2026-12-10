// SRV-SLIKA on the dev fake server: the signed-in person's own profile photo
// (me.profile-photo.get, .put, .delete and me.profile-photo-image.get). Each
// account keeps its own photo as long as the fake runs. The real checks (a whole
// PNG or JPEG, the limits, dropping metadata) are server/http/profile-photo and the table;
// this fake checks the signature only: PNG reads its size from the IHDR, JPEG is 1x1.
import { createHash } from "node:crypto";

import type { Handlers } from "./server.ts";

type Stored = {
  mediaType: "image/png" | "image/jpeg";
  width: number;
  height: number;
  bytes: Buffer;
  sha256: string;
  updatedAt: string;
};

const PHOTOS = new WeakMap<object, Stored>();

const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const JPEG = Buffer.from("ffd8ff", "hex");

function describe(bytes: Buffer): Pick<Stored, "mediaType" | "width" | "height"> | null {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(PNG)) {
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    if (width < 1 || height < 1 || width > 4096 || height > 4096) return null;
    return { mediaType: "image/png", width, height };
  }
  if (bytes.length >= 4 && bytes.subarray(0, 3).equals(JPEG)) {
    return { mediaType: "image/jpeg", width: 1, height: 1 };
  }
  return null;
}

const answer = ({ mediaType, width, height, bytes, sha256, updatedAt }: Stored) => ({
  url: `/api/v1/me/profile-photo/${sha256}`,
  mediaType,
  width,
  height,
  sha256,
  bytes: bytes.length,
  updatedAt,
});

export const PROFILE_PHOTO_HANDLERS: Handlers = {
  "me.profile-photo.get": ({ account }) => {
    if (account === null) return { error: "unauthorized" };
    const stored = PHOTOS.get(account);
    return { status: 200, body: { photo: stored === undefined ? null : answer(stored) } };
  },
  "me.profile-photo-image.get": ({ account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const stored = PHOTOS.get(account);
    if (stored === undefined || stored.sha256 !== params.hash) return { error: "not_found" };
    return {
      status: 200,
      headers: {
        "cache-control": "private, max-age=31536000, immutable",
        etag: `"${stored.sha256}"`,
        "x-content-type-options": "nosniff",
      },
      body: new Blob([stored.bytes], { type: stored.mediaType }),
    };
  },
  "me.profile-photo.put": ({ account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const bytes = Buffer.from(body.imageBase64, "base64");
    const kind = describe(bytes);
    if (kind === null || bytes.length > 2 * 1024 * 1024) return { error: "invalid_input" };
    const stored: Stored = {
      ...kind,
      bytes,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      updatedAt: new Date(now).toISOString(),
    };
    PHOTOS.set(account, stored);
    return { status: 200, body: { photo: answer(stored) } };
  },
  "me.profile-photo.delete": ({ account }) => {
    if (account === null) return { error: "unauthorized" };
    PHOTOS.delete(account);
    return { status: 204 };
  },
};
