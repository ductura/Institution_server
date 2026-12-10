import type { WithActor } from "../index.ts";

/**
 * SRV-SLIKA: the database port of a person's own profile photo (migration
 * 20261221920000_profile_photo.sql). The account comes only from the session
 * behind the token; no call takes another, so nobody reaches another person's
 * photo, whatever the role.
 *
 * - `read`: the caller's photo without the bytes, or null when there is none.
 * - `bytes`: the bytes and their type, only under the current SHA-256 of the
 *   caller's own photo; anything else is "not_found".
 * - `put`: replaces the caller's photo and reads it back in the same
 *   transaction.
 * - `remove`: removes the caller's photo; removing none is not an error.
 *
 * ZD401 and ZD422 are outcomes, never thrown; any other error and any row
 * outside its shape are programming faults and throw.
 */

export type ProfilePhotoMediaType = "image/png" | "image/jpeg";

export type StoredProfilePhoto = {
  readonly mediaType: ProfilePhotoMediaType;
  readonly width: number;
  readonly height: number;
  readonly sha256: string;
  readonly bytes: number;
  /** Date.toISOString of updated_at. */
  readonly updatedAt: string;
};

export type ProfilePhotoPut = {
  readonly mediaType: ProfilePhotoMediaType;
  readonly bytes: Buffer;
  readonly width: number;
  readonly height: number;
};

export type ProfilePhotoReadOutcome =
  | { readonly status: "ok"; readonly photo: StoredProfilePhoto | null }
  | { readonly status: "unauthorized" };

export type ProfilePhotoBytesOutcome =
  | { readonly status: "ok"; readonly mediaType: ProfilePhotoMediaType; readonly bytes: Buffer }
  | { readonly status: "unauthorized" | "not_found" };

export type ProfilePhotoPutOutcome =
  | { readonly status: "ok"; readonly photo: StoredProfilePhoto }
  | { readonly status: "unauthorized" | "invalid_input" };

export type ProfilePhotoRemoveOutcome = { readonly status: "ok" | "unauthorized" };

export type ProfilePhotoStore = {
  read(token: string): Promise<ProfilePhotoReadOutcome>;
  bytes(token: string, sha256: string): Promise<ProfilePhotoBytesOutcome>;
  put(token: string, write: ProfilePhotoPut): Promise<ProfilePhotoPutOutcome>;
  remove(token: string): Promise<ProfilePhotoRemoveOutcome>;
};

const COLUMNS = `media_type AS "mediaType", width, height, sha256, bytes, updated_at AS "updatedAt"`;
const SQL = {
  read: `SELECT ${COLUMNS} FROM identity.my_profile_photo()`,
  bytes: `SELECT media_type AS "mediaType", photo FROM identity.my_profile_photo_bytes($1::text)`,
  put: `SELECT ${COLUMNS} FROM identity.set_my_profile_photo($1::bytea, $2::text, $3::integer, $4::integer)`,
  remove: `SELECT identity.delete_my_profile_photo() AS removed`,
} as const;

const SHA256 = /^[0-9a-f]{64}$/u;
const MEDIA = new Set<unknown>(["image/png", "image/jpeg"]);
/** The bounds of the table (identity.profile_photo). */
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_PIXELS = 4096;

function codeOf(error: unknown): unknown {
  try {
    return error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

type Row = Record<string, unknown>;

const whole = (value: unknown, max: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= max;

/** A row of identity.my_profile_photo as the port's shape; throws on anything else. */
function photoOf(row: Row): StoredProfilePhoto {
  const { mediaType, width, height, sha256, bytes, updatedAt } = row;
  if (
    !MEDIA.has(mediaType) ||
    !whole(width, MAX_PIXELS) ||
    !whole(height, MAX_PIXELS) ||
    typeof sha256 !== "string" ||
    !SHA256.test(sha256) ||
    !whole(bytes, MAX_BYTES) ||
    !(updatedAt instanceof Date) ||
    Number.isNaN(updatedAt.getTime())
  ) {
    throw new Error("profile photo: invalid row");
  }
  return {
    mediaType: mediaType as ProfilePhotoMediaType,
    width,
    height,
    sha256,
    bytes,
    updatedAt: updatedAt.toISOString(),
  };
}

function oneOrNone(rows: Row[]): StoredProfilePhoto | null {
  if (rows.length > 1) throw new Error("profile photo: more than one row");
  return rows.length === 0 ? null : photoOf(rows[0]!);
}

export function createProfilePhotoStore(withActor: WithActor): ProfilePhotoStore {
  return {
    async read(token) {
      try {
        const { rows } = await withActor(token, (tx) => tx.query<Row>(SQL.read));
        return { status: "ok", photo: oneOrNone(rows) };
      } catch (error) {
        if (codeOf(error) === "ZD401") return { status: "unauthorized" };
        throw error;
      }
    },
    async bytes(token, sha256) {
      // A malformed hash never reaches the database, but still needs a session.
      const hash = SHA256.test(sha256) ? sha256 : "";
      try {
        const { rows } = await withActor(token, (tx) => tx.query<Row>(SQL.bytes, [hash]));
        if (rows.length === 0) return { status: "not_found" };
        const row = rows[0]!;
        if (rows.length > 1 || !MEDIA.has(row.mediaType) || !Buffer.isBuffer(row.photo)) {
          throw new Error("profile photo: invalid bytes row");
        }
        return {
          status: "ok",
          mediaType: row.mediaType as ProfilePhotoMediaType,
          bytes: row.photo,
        };
      } catch (error) {
        if (codeOf(error) === "ZD401") return { status: "unauthorized" };
        throw error;
      }
    },
    async put(token, write) {
      try {
        const { rows } = await withActor(token, (tx) =>
          tx.query<Row>(SQL.put, [write.bytes, write.mediaType, write.width, write.height]),
        );
        const photo = oneOrNone(rows);
        if (photo === null) throw new Error("profile photo: no row after the write");
        return { status: "ok", photo };
      } catch (error) {
        switch (codeOf(error)) {
          case "ZD401":
            return { status: "unauthorized" };
          case "ZD422":
            return { status: "invalid_input" };
          default:
            throw error;
        }
      }
    },
    async remove(token) {
      try {
        const { rows } = await withActor(token, (tx) => tx.query<Row>(SQL.remove));
        if (rows.length !== 1 || typeof rows[0]!.removed !== "boolean") {
          throw new Error("profile photo: invalid remove row");
        }
        return { status: "ok" };
      } catch (error) {
        if (codeOf(error) === "ZD401") return { status: "unauthorized" };
        throw error;
      }
    },
  };
}
