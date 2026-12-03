import type { WithActor } from "../index.ts";

/**
 * SRV-USTANOVA-ZNAK: the database port of the display mark of an institution
 * (migration 20261221470000_institution_branding.sql). The institution and
 * the author come only from the session behind the token.
 *
 * - `read`: everyone with a live session of the institution; the row without
 *   bytes, or null when the institution has none.
 * - `logo`: the bytes and their type, only under the current SHA-256 of the
 *   caller's own institution; anything else is "not_found".
 * - `writer`: whether the token is a live session of a confirmed
 *   administrator, asked before the logo of a write is read at all, so a
 *   caller who may not write never makes the server inflate an image.
 * - `put`: a confirmed administrator of the institution replaces the row.
 *
 * ZD401, ZD403 and ZD422 are outcomes, never thrown; any other error and any
 * row outside its shape are programming faults and throw.
 */

export type StoredBranding = {
  readonly shortLabel: string;
  readonly universityNameHr: string | null;
  readonly universityNameEn: string | null;
  readonly logo: {
    readonly mediaType: "image/png" | "image/webp";
    readonly width: number;
    readonly height: number;
    readonly sha256: string;
    readonly bytes: number;
  } | null;
  readonly sourceUrl: string | null;
  readonly permissionNote: string | null;
  /** Date.toISOString of updated_at. */
  readonly updatedAt: string;
};

export type BrandingPut = {
  readonly shortLabel: string;
  readonly universityNameHr: string | null;
  readonly universityNameEn: string | null;
  readonly sourceUrl: string | null;
  readonly permissionNote: string | null;
  readonly logo: {
    readonly mediaType: "image/png" | "image/webp";
    readonly bytes: Buffer;
    readonly width: number;
    readonly height: number;
  } | null;
};

export type BrandingReadOutcome =
  | { readonly status: "ok"; readonly branding: StoredBranding | null }
  | { readonly status: "unauthorized" };

export type LogoOutcome =
  | {
      readonly status: "ok";
      readonly mediaType: "image/png" | "image/webp";
      readonly bytes: Buffer;
    }
  | { readonly status: "unauthorized" | "not_found" };

export type BrandingWriterOutcome = { readonly status: "ok" | "unauthorized" | "forbidden" };

export type BrandingPutOutcome =
  | { readonly status: "ok"; readonly branding: StoredBranding }
  | { readonly status: "unauthorized" | "forbidden" | "invalid_input" };

export type InstitutionBrandingStore = {
  read(token: string): Promise<BrandingReadOutcome>;
  logo(token: string, sha256: string): Promise<LogoOutcome>;
  writer(token: string): Promise<BrandingWriterOutcome>;
  put(token: string, write: BrandingPut): Promise<BrandingPutOutcome>;
};

const SQL = {
  read: `SELECT short_label AS "shortLabel", university_name_hr AS "universityNameHr",
      university_name_en AS "universityNameEn", logo_media_type AS "mediaType",
      logo_width AS width, logo_height AS height, logo_sha256 AS sha256, logo_bytes AS bytes,
      source_url AS "sourceUrl", permission_note AS "permissionNote", updated_at AS "updatedAt"
    FROM app.my_institution_branding()`,
  writer: `SELECT (SELECT a.user_id FROM app.current_actor() a) IS NOT NULL AS authenticated,
      institution.actor_has_role('admin') AS admin`,
  logo: `SELECT media_type AS "mediaType", logo FROM app.my_institution_logo($1::text)`,
  put: `SELECT updated_at FROM app.put_institution_branding($1::text, $2::text, $3::text,
      $4::bytea, $5::text, $6::integer, $7::integer, $8::text, $9::text)`,
} as const;

const SHA256 = /^[0-9a-f]{64}$/u;
const MEDIA = new Set(["image/png", "image/webp"]);

function codeOf(error: unknown): unknown {
  try {
    return error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

type Row = Record<string, unknown>;

const nullableText = (value: unknown): value is string | null =>
  value === null || typeof value === "string";
const pixels = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 4096;

/** The row of app.my_institution_branding as the port's shape; throws on anything else. */
function brandingOf(row: Row): StoredBranding {
  const { shortLabel, universityNameHr, universityNameEn, sourceUrl, permissionNote } = row;
  const { mediaType, width, height, sha256, bytes, updatedAt } = row;
  if (
    typeof shortLabel !== "string" ||
    !nullableText(universityNameHr) ||
    !nullableText(universityNameEn) ||
    !nullableText(sourceUrl) ||
    !nullableText(permissionNote) ||
    !(updatedAt instanceof Date) ||
    Number.isNaN(updatedAt.getTime())
  ) {
    throw new Error("institution branding: invalid row");
  }
  let logo: StoredBranding["logo"] = null;
  if (mediaType !== null) {
    if (
      typeof mediaType !== "string" ||
      !MEDIA.has(mediaType) ||
      !pixels(width) ||
      !pixels(height) ||
      typeof sha256 !== "string" ||
      !SHA256.test(sha256) ||
      typeof bytes !== "number" ||
      !Number.isSafeInteger(bytes) ||
      bytes < 1
    ) {
      throw new Error("institution branding: invalid logo row");
    }
    logo = { mediaType: mediaType as "image/png" | "image/webp", width, height, sha256, bytes };
  }
  return {
    shortLabel,
    universityNameHr,
    universityNameEn,
    logo,
    sourceUrl,
    permissionNote,
    updatedAt: updatedAt.toISOString(),
  };
}

export function createInstitutionBrandingStore(withActor: WithActor): InstitutionBrandingStore {
  const readIn = async (tx: {
    query: (text: string) => Promise<{ rows: Row[] }>;
  }): Promise<StoredBranding | null> => {
    const { rows } = await tx.query(SQL.read);
    if (rows.length > 1) throw new Error("institution branding: more than one row");
    return rows.length === 0 ? null : brandingOf(rows[0]!);
  };
  return {
    async read(token) {
      try {
        return { status: "ok", branding: await withActor(token, (tx) => readIn(tx)) };
      } catch (error) {
        if (codeOf(error) === "ZD401") return { status: "unauthorized" };
        throw error;
      }
    },
    async logo(token, sha256) {
      // A malformed hash never reaches the database, but still needs a session.
      const hash = SHA256.test(sha256) ? sha256 : "";
      try {
        const { rows } = await withActor(token, (tx) => tx.query<Row>(SQL.logo, [hash]));
        if (rows.length === 0) return { status: "not_found" };
        const row = rows[0]!;
        if (rows.length > 1 || !MEDIA.has(row.mediaType as string) || !Buffer.isBuffer(row.logo)) {
          throw new Error("institution branding: invalid logo row");
        }
        return {
          status: "ok",
          mediaType: row.mediaType as "image/png" | "image/webp",
          bytes: row.logo,
        };
      } catch (error) {
        if (codeOf(error) === "ZD401") return { status: "unauthorized" };
        throw error;
      }
    },
    async writer(token) {
      try {
        const { rows } = await withActor(token, (tx) => tx.query<Row>(SQL.writer));
        const row = rows[0];
        if (rows.length !== 1 || typeof row!.authenticated !== "boolean") {
          throw new Error("institution branding: invalid writer row");
        }
        if (!row!.authenticated) return { status: "unauthorized" };
        return { status: row!.admin === true ? "ok" : "forbidden" };
      } catch (error) {
        if (codeOf(error) === "ZD401") return { status: "unauthorized" };
        throw error;
      }
    },
    async put(token, write) {
      try {
        const stored = await withActor(token, async (tx) => {
          await tx.query(SQL.put, [
            write.shortLabel,
            write.universityNameHr,
            write.universityNameEn,
            write.logo?.bytes ?? null,
            write.logo?.mediaType ?? null,
            write.logo?.width ?? null,
            write.logo?.height ?? null,
            write.sourceUrl,
            write.permissionNote,
          ]);
          return readIn(tx);
        });
        if (stored === null) throw new Error("institution branding: no row after the write");
        return { status: "ok", branding: stored };
      } catch (error) {
        switch (codeOf(error)) {
          case "ZD401":
            return { status: "unauthorized" };
          case "ZD403":
            return { status: "forbidden" };
          case "ZD422":
            return { status: "invalid_input" };
          default:
            throw error;
        }
      }
    },
  };
}
