import { readLogo, type Logo } from "./image.ts";

// SRV-USTANOVA-ZNAK: the body of institution.branding.put after its contract
// shape (server/contracts InstitutionBrandingInput) as the database port takes
// it. The logo type and bytes come together or not at all, and the bytes must
// be a whole PNG or WebP of that type (readLogo). One-line labels, the https
// source and the note are judged again by the table (ZD422).

export type BrandingWrite = {
  readonly shortLabel: string;
  readonly universityNameHr: string | null;
  readonly universityNameEn: string | null;
  readonly sourceUrl: string | null;
  readonly permissionNote: string | null;
  readonly logo: Logo | null;
};

const KEYS = [
  "shortLabel",
  "universityNameHr",
  "universityNameEn",
  "sourceUrl",
  "permissionNote",
  "logoMediaType",
  "logoBase64",
] as const;

/** A text without whitespace at its ends, or null where null is allowed. */
const text = (value: unknown, nullable: boolean): value is string | null =>
  (nullable && value === null) ||
  (typeof value === "string" && value.length > 0 && value.trim() === value);

/** The write of `value`, or undefined (422). Never throws. */
export function parseBrandingBody(value: unknown): BrandingWrite | undefined {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return;
    const body = value as Record<string, unknown>;
    const own = Object.keys(body);
    if (own.length !== KEYS.length || !KEYS.every((key) => Object.hasOwn(body, key))) return;
    const { shortLabel, universityNameHr, universityNameEn, sourceUrl, permissionNote } = body;
    if (typeof shortLabel !== "string" || !text(shortLabel, false) || [...shortLabel].length > 6)
      return;
    if (!text(universityNameHr, true) || !text(universityNameEn, true)) return;
    if (!text(sourceUrl, true) || !text(permissionNote, true)) return;
    if (sourceUrl !== null && !/^https:\/\/\S+$/u.test(sourceUrl)) return;
    let logo: Logo | null = null;
    if (body.logoMediaType !== null || body.logoBase64 !== null) {
      const read = readLogo(body.logoMediaType, body.logoBase64);
      if (read === undefined) return;
      logo = read;
    }
    return {
      shortLabel: shortLabel as string,
      universityNameHr,
      universityNameEn,
      sourceUrl,
      permissionNote,
      logo,
    };
  } catch {
    return undefined;
  }
}
