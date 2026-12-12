import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { OPERATOR_DOOR, RequestRef } from "./institution-onboarding.ts";
import { MUTATION_GUARD } from "./shared.ts";

// SRV-USTANOVA-ZNAK (Ductus#2063, Daniel 3 Dec 2026): the display mark of the
// caller's institution comes from the server (institution.branding, migration
// 20261221460000), not from a list written into WEB. Everyone with a live
// session of the institution reads it; a confirmed administrator of that
// institution writes it. The logo is PNG or WebP only, never SVG, at most
// 256 KiB; its address carries its SHA-256, so a cached copy never changes.

/** The largest logo in bytes (256 KiB); the table refuses more. */
export const INSTITUTION_LOGO_MAX_BYTES = 262_144;
/** The largest width or height of a logo in pixels; the table refuses more. */
export const INSTITUTION_LOGO_MAX_PIXELS = 4096;
/** The longest short label (ERF, FPZ, FFZG ...). */
export const INSTITUTION_SHORT_LABEL_MAX = 6;
/** The body limit of the PUT: the logo in Base64 and the texts. */
export const INSTITUTION_BRANDING_MAX_BODY_BYTES = 360_000;

const SHA256 = Type.String({ pattern: "^[0-9a-f]{64}$" });
const LogoMediaType = Type.Union([Type.Literal("image/png"), Type.Literal("image/webp")]);
const ShortLabel = Type.String({ minLength: 1, maxLength: INSTITUTION_SHORT_LABEL_MAX });
const UniversityName = Type.Union([Type.String({ minLength: 1, maxLength: 200 }), Type.Null()]);
const SourceUrl = Type.Union([
  Type.String({ minLength: 9, maxLength: 2000, pattern: "^https://\\S+$" }),
  Type.Null(),
]);
const PermissionNote = Type.Union([Type.String({ minLength: 1, maxLength: 500 }), Type.Null()]);
const Pixels = Type.Integer({ minimum: 1, maximum: INSTITUTION_LOGO_MAX_PIXELS });

/** The stored logo without its bytes: where to fetch them and what they are. */
export const InstitutionLogo = closed({
  /** /api/v1/institution/branding/logo/{hash}: the hash is the version. */
  url: Type.String({ pattern: "^/api/v1/institution/branding/logo/[0-9a-f]{64}$" }),
  mediaType: LogoMediaType,
  width: Pixels,
  height: Pixels,
  sha256: SHA256,
  bytes: Type.Integer({ minimum: 1, maximum: INSTITUTION_LOGO_MAX_BYTES }),
});
export type InstitutionLogo = Static<typeof InstitutionLogo>;

/**
 * The mark of the caller's institution. Without a row every field is null:
 * WEB then shows the neutral Ductura mark.
 */
export const InstitutionBranding = closed({
  shortLabel: Type.Union([ShortLabel, Type.Null()]),
  universityNameHr: UniversityName,
  universityNameEn: UniversityName,
  logo: Type.Union([InstitutionLogo, Type.Null()]),
  sourceUrl: SourceUrl,
  permissionNote: PermissionNote,
  updatedAt: Type.Union([
    Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" }),
    Type.Null(),
  ]),
});
export type InstitutionBranding = Static<typeof InstitutionBranding>;

/**
 * The whole mark at once (a PUT replaces it). The logo is flat beside the
 * texts: the contract generator compiles one level of nested object only.
 * logoMediaType and logoBase64 are both null (no logo) or both set.
 */
const BRANDING_INPUT = {
  shortLabel: ShortLabel,
  universityNameHr: UniversityName,
  universityNameEn: UniversityName,
  sourceUrl: SourceUrl,
  permissionNote: PermissionNote,
  logoMediaType: Type.Union([LogoMediaType, Type.Null()]),
  logoBase64: Type.Union([
    Type.String({ minLength: 4, maxLength: 349_528, pattern: "^[A-Za-z0-9+/]+={0,2}$" }),
    Type.Null(),
  ]),
};
export const InstitutionBrandingInput = closed(BRANDING_INPUT);
export type InstitutionBrandingInput = Static<typeof InstitutionBrandingInput>;

export const institutionBrandingGet = defineRoute({
  id: "institution.branding.get",
  method: "GET",
  path: "/api/v1/institution/branding",
  inventory: "app/api/institution/branding/route.ts",
  access: "signed_in",
  summary:
    "The display mark of the caller's institution, for everyone with a live session of it: {shortLabel, universityNameHr, universityNameEn, logo, sourceUrl, permissionNote, updatedAt}. logo is {url, mediaType, width, height, sha256, bytes} without the bytes, or null; url names the bytes by their SHA-256. An institution without a mark is 200 with every field null, and WEB shows the neutral mark. The institution comes only from the session. No query.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the mark of the caller's institution, or every field null",
      body: InstitutionBranding,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(422, "invalid_input"), error(503, "unavailable")],
});

export const institutionBrandingLogoGet = defineRoute({
  id: "institution.branding-logo.get",
  method: "GET",
  path: "/api/v1/institution/branding/logo/{hash}",
  inventory: "app/api/institution/branding/logo/[hash]/route.ts",
  access: "signed_in",
  summary:
    "The bytes of the logo of the caller's institution, image/png or image/webp, with X-Content-Type-Options: nosniff, an ETag of the SHA-256 and Cache-Control: private, max-age=31536000, immutable. hash is the current SHA-256 in lowercase hex; any other hash, another institution's hash and an institution without a logo are 404.",
  request: { params: closed({ hash: Type.String({ minLength: 1, maxLength: 64 }) }) },
  responses: [
    {
      status: 200,
      description: "the logo bytes",
      contentType: ["image/png", "image/webp"],
      headers: ["cache-control", "etag", "x-content-type-options"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const institutionBrandingPut = defineRoute({
  id: "institution.branding.put",
  method: "PUT",
  path: "/api/v1/institution/branding",
  inventory: "app/api/institution/branding/route.ts",
  access: "institution_admin",
  summary:
    "A confirmed administrator of the institution replaces its display mark: exactly {shortLabel, universityNameHr, universityNameEn, sourceUrl, permissionNote, logoMediaType, logoBase64}, sent as application/json, at most 360000 bytes. shortLabel is one line of 1 to 6 characters; the names are one line of at most 200 characters or null; sourceUrl is an https address or null; permissionNote is one line of at most 500 characters or null. The logo is image/png or image/webp in Base64, at most 262144 bytes and 4096 pixels a side, and its bytes must start with the signature of that type; SVG and any other type are 422 invalid_input, as is a logo type without bytes or bytes without a type. Both null remove the logo. A teacher, a student and an account without a confirmed administrator role are 403. The institution and the author come from the session, never from the body. The answer is the stored mark, as institution.branding.get gives it.",
  request: {
    contentType: "application/json",
    maxBodyBytes: INSTITUTION_BRANDING_MAX_BODY_BYTES,
    body: InstitutionBrandingInput,
  },
  responses: [
    {
      status: 200,
      description: "the stored mark",
      body: InstitutionBranding,
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

/** The body limit of the operator's PUT: the administrator's and the reference. */
export const OPS_INSTITUTION_BRANDING_MAX_BODY_BYTES = INSTITUTION_BRANDING_MAX_BODY_BYTES + 512;

/** The administrator's body and the reference of the written request. */
export const OpsInstitutionBrandingInput = closed({ ...BRANDING_INPUT, requestRef: RequestRef });

// NF-O-USTANOVE-SRV: the platform operator sets the mark of the chosen
// institution, named by its slug, when it is brought in.
export const opsInstitutionBrandingPut = defineRoute({
  id: "ops.institution-branding.put",
  method: "PUT",
  path: "/api/v1/ops/institutions/{slug}/branding",
  inventory: "app/api/ops/institutions/[slug]/branding/route.ts",
  access: "operator",
  summary: `The operator replaces the display mark of the institution named by its slug: exactly the body of institution.branding.put and requestRef, the reference of the institution's written request, sent as application/json, at most 360512 bytes, under the same rules (PNG or WebP only, never SVG; 422 otherwise). An unknown slug is 404. The row keeps the request's reference in place of an administrator, and every accepted write is logged with the operator's account. The answer is the stored mark, as institution.branding.get gives it to the institution. ${OPERATOR_DOOR}`,
  request: {
    params: closed({ slug: Type.String({ minLength: 1, maxLength: 64 }) }),
    contentType: "application/json",
    maxBodyBytes: OPS_INSTITUTION_BRANDING_MAX_BODY_BYTES,
    body: OpsInstitutionBrandingInput,
  },
  responses: [
    {
      status: 200,
      description: "the stored mark",
      body: InstitutionBranding,
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthenticated"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const institutionBrandingRoutes = [
  institutionBrandingGet,
  institutionBrandingLogoGet,
  institutionBrandingPut,
  opsInstitutionBrandingPut,
] as const;
