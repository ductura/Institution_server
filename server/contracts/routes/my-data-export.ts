import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error, problemFields } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// POST-SRV-MOJI-PODACI (Daniel 12. 12. 2026., settings and sounds): the
// download of "my data" for every role (GDPR art. 15 and 20), after the
// pattern of the student data export (student-data-export.ts): the signed-in
// person asks, the server makes a one-time link token, the database keeps
// only its SHA-256 (migration 20261225260000) and the package is downloaded
// once within 24 hours. Nothing waits for a worker: the package is read from
// the database when the link is used. It holds the profile, the personal
// settings, the history of their changes, the metadata of the person's own
// notifications and the messages the person wrote, and a student's own
// Studio notebooks (STUDIO-UGR-S7, contract T8), never another person's
// data; the works (student.data-exports.post) are not in it.

/** Lowercase UUID, as PostgreSQL writes uuid. */
const ExportId = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** Date.toISOString of a finite instant. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
/** The link token: 32 random bytes in base64url. */
const LinkToken = Type.String({ pattern: "^[A-Za-z0-9_-]{43}$" });

// The reasons of the two refusals of the request, sent on every such answer;
// the text behind reasonKey is in the server's catalogue (locales,
// myDataExport). Optional in v1: a new response field.
export const MY_DATA_EXPORT_ALREADY_OPEN = "my_data_export_already_open";
export const MY_DATA_EXPORT_ALREADY_OPEN_KEY = "myDataExport.alreadyOpen";
export const MY_DATA_EXPORT_DAILY_LIMIT = "my_data_export_daily_limit";
export const MY_DATA_EXPORT_DAILY_LIMIT_KEY = "myDataExport.dailyLimit";

const OpenConflict = closed({
  error: Type.Literal("conflict"),
  ...problemFields("conflict", 409),
  reason: Type.Optional(
    Type.Literal(MY_DATA_EXPORT_ALREADY_OPEN, {
      description:
        "The caller already has an export whose link is neither used nor expired; sent on every 409 of the request.",
    }),
  ),
  reasonKey: Type.Optional(
    Type.Literal(MY_DATA_EXPORT_ALREADY_OPEN_KEY, {
      description: "The key of the reason's text in the server's catalogue (locales).",
    }),
  ),
});
const DailyLimit = closed({
  error: Type.Literal("too_many_attempts"),
  ...problemFields("too_many_attempts", 429),
  reason: Type.Optional(
    Type.Literal(MY_DATA_EXPORT_DAILY_LIMIT, {
      description:
        "The caller already made 3 requests in the last 24 hours; sent on every 429 of the request.",
    }),
  ),
  reasonKey: Type.Optional(
    Type.Literal(MY_DATA_EXPORT_DAILY_LIMIT_KEY, {
      description: "The key of the reason's text in the server's catalogue (locales).",
    }),
  ),
});

export const myDataExportsPost = defineRoute({
  id: "profile.my-data-exports.post",
  method: "POST",
  path: "/api/v1/profile/my-data-exports",
  inventory: "app/api/profile/my-data-exports/route.ts",
  access: "signed_in",
  summary:
    "A signed-in person of any role asks for the package of their own data: exactly {}, at most 64 bytes, as application/json. The package holds the profile (name, institution, roles in force, interface language), the personal settings, the history of their changes, the kind and times of the caller's own notifications and the messages the caller wrote; never another person's data, never the works (student.data-exports.post). One export may be open at a time (409 conflict) and at most 3 requests are accepted in 24 hours (429 too_many_attempts). The one-time link token is returned only in this answer and is stored only as its SHA-256; the package is downloaded once with profile.my-data-export.get before expiresAt, 24 hours after the request.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 64,
    body: Type.Object({}, { maxProperties: 0 }),
  },
  responses: [
    {
      status: 201,
      description:
        "the request is recorded; the token is shown only here. The messages of the package include those the caller wrote beside a work (workMessages); the package also holds the notes the caller wrote to named versions (versionNotes) and the caller's own Studio notebook (studioNotebooks)",
      body: closed({ exportId: ExportId, token: LinkToken, expiresAt: Instant }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(409, "conflict", OpenConflict),
    error(429, "too_many_attempts", DailyLimit),
    error(503, "unavailable"),
  ],
});

export const myDataExportGet = defineRoute({
  id: "profile.my-data-export.get",
  method: "GET",
  path: "/api/v1/profile/my-data-export/{token}",
  inventory: "app/api/profile/my-data-export/[token]/route.ts",
  access: "anyone",
  summary:
    "Download of the package of the caller's own data through its one-time link, without a session: application/zip (moji-podaci.zip) the first time within 24 hours of the request, as an attachment; X-Content-SHA256 is the SHA-256 of the body. The ZIP holds moji-podaci.json (the data, machine-readable) and moji-podaci.html (the same data, readable). The data are read when the link is used. A used, expired or unknown link is 410, as a problem.",
  request: {
    params: closed({ token: LinkToken }),
  },
  responses: [
    {
      status: 200,
      description: "ZIP bytes; the contract format has no binary body",
      headers: ["content-disposition", "cache-control", "x-content-sha256"],
    },
  ],
  errors: [error(410, "not_allowed"), error(503, "unavailable")],
});

export const myDataExportRoutes = [myDataExportsPost, myDataExportGet] as const;
