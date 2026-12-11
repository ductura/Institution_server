import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { CLOUD_RETURN_PATH_PATTERN } from "./cloud-import.ts";
import { MUTATION_GUARD } from "./shared.ts";

// SRV-GDOCS (Graditelj, Ductus#2071 c.7627669847): import from Google Docs and
// export of a work to Google Docs, off behind a switch (GDOCS_ENABLED in
// server/domain/gdocs) until the owner turns it on with the Google OAuth
// client in the environment. The import has no route of its own: it is the
// existing cloud import with provider google (cloud-import.ts), which already
// reads a Google document as DOCX through the DOCX import (D-79, D-44). These
// routes add what the web needs to show both buttons, the consent that is not
// bound to the import gate of one work, and the export. The access is delegated to
// the files the application creates (drive.file), never a sign-in (D-09); the
// token stays in the memory of the server, bound to the session, shared with the
// cloud import of the same session, and never reaches the browser. The
// consent returns through cloud-imports.callback.get, as for the import.

const END = "(?![\\s\\S])";
const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
/** isDocumentId: 1 to 256 code points, trimmed, no control character (as import.ts). */
const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)${END}`,
});
const Instant = Type.String({
  pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z${END}`,
});
/** A Drive file id as Drive gives it (server/domain/gdocs GDOCS_FILE_ID_PATTERN). */
const FileId = Type.String({ pattern: "^[A-Za-z0-9_-]{10,256}$" });
const OFF = error(503, "gdocs_disabled");

export const gdocsStatusGet = defineRoute({
  id: "gdocs.status.get",
  method: "GET",
  path: "/api/v1/gdocs",
  inventory: "app/api/gdocs/route.ts",
  access: "signed_in",
  summary:
    "Whether this session may import from and export to Google Docs. enabled is true only while the server's switch is on, the server has the Google OAuth client and the caller's institution turned the Google source on; while false the web shows neither button and every other gdocs route is 503 gdocs_disabled. connected is true while this session holds a Google access token (also the one of the cloud import). Writes nothing.",
  request: {},
  responses: [
    {
      status: 200,
      description: "whether the feature is on and connected",
      body: closed({ enabled: Type.Boolean(), connected: Type.Boolean() }),
    },
  ],
  errors: [error(401, "unauthorized"), error(503, "unavailable")],
});

export const gdocsConnectPost = defineRoute({
  id: "gdocs.connect.post",
  method: "POST",
  path: "/api/v1/gdocs/connect",
  inventory: "app/api/gdocs/connect/route.ts",
  access: "signed_in",
  summary:
    "Starts the session's delegated access to Google Drive for the files the application creates and the ones the user picks (drive.file): {returnPath} as application/json, a local path of the web application (one whose dot segments resolve outside it is 422 invalid_input). 200 gives authorizationUrl, Google's consent page (authorization code with PKCE S256, no offline access), to open within 10 minutes (expiresAt). Google returns the browser to cloud-imports.callback.get, which goes back to returnPath with cloudImport=connected or failed. While the feature is off 503 gdocs_disabled.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({ returnPath: Type.String({ pattern: CLOUD_RETURN_PATH_PATTERN }) }),
  },
  responses: [
    {
      status: 200,
      description: "Google's consent page to open",
      body: closed({
        authorizationUrl: Type.String({ minLength: 9, maxLength: 4096, pattern: "^https://" }),
        expiresAt: Instant,
      }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    OFF,
    error(503, "unavailable"),
  ],
});

export const workGdocsExportPost = defineRoute({
  id: "work.gdocs-export.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/gdocs-export",
  inventory: "app/api/works/[documentId]/gdocs-export/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "Saves one saved version of a work as a new Google document in the caller's own Google Drive: the same DOCX as work.export.get (format docx), converted by Drive. {versionId} as application/json, a revision from work.versions.get; {} exports the newest saved version. The caller is whoever may download that DOCX (the owner and the teacher of the assignment; a teacher's read writes the access log). 200 gives the new file's id and its page on docs.google.com. While the feature is off 503 gdocs_disabled; without a live Google connection of this session 409 cloud_not_connected (a token Google refuses is forgotten and answers the same). Another's, an unknown or a malformed work, and an unknown version, are 404. A DOCX over 5 MiB is 413 body_too_large; a work that has no DOCX (slides, a spreadsheet) or a failed upload is 503 unavailable.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 256,
    body: closed({
      versionId: Type.Optional(Type.String({ pattern: `^[1-9][0-9]{0,15}${END}` })),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the new Google document",
      body: closed({
        fileId: FileId,
        documentUrl: Type.String({
          pattern: `^https://docs\\.google\\.com/document/d/[A-Za-z0-9_-]{10,256}/edit${END}`,
        }),
        revision: Type.Integer({ minimum: 1 }),
      }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "not_found"),
    error(409, "cloud_not_connected"),
    OFF,
    error(503, "unavailable"),
  ],
});

export const gdocsRoutes = [gdocsStatusGet, gdocsConnectPost, workGdocsExportPost] as const;
