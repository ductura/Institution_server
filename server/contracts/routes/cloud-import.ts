import { Type } from "@sinclair/typebox";

import {
  ImportTraceV1,
  IMPORT_TRACE_KINDS_V1,
  MAX_IMPORT_RAW_BYTES,
  SHA256_HEX_PATTERN,
  UUID_V4_PATTERN,
} from "../import/index.ts";
import { closed, defineRoute, error } from "../schema/index.ts";

import { ImportContentV2, workImportsPost } from "./import.ts";
import { RequestKeyKeptWithRecord, RequestKeyOfCloudMilestoneImport } from "./request-key.ts";
import { MUTATION_GUARD } from "./shared.ts";
import { WorkMilestoneId } from "./work-milestones.ts";

// F4-PM2-R21-SRV (M8.11, DAN-438; D-198 t. 1 and t. 5): the student owner
// reads saved versions of one file they pick in OneDrive, SharePoint (both
// Microsoft Graph, provider "microsoft") or Google Drive (provider "google")
// and imports one of them into a work. It is an import by D-79: only while the
// assignment allows import (the same collaboration.import_gate as
// work.imports.post), every version enters as "imported" (D-44), never as
// "observed". The access is delegated to the file, never a sign-in (D-09): the
// server holds the provider's access token in memory only, bound to the
// session, and never sends it to the browser. The feature is off (503
// cloud_import_disabled) until the provider's OAuth client is configured.
// A version list never claims that the provider has no other versions
// (`complete` is always false). The preview is confirmed with the existing
// work.imports.confirm.post.

export const CLOUD_IMPORT_PROVIDERS = Object.freeze(["microsoft", "google"] as const);
export type CloudImportProvider = (typeof CLOUD_IMPORT_PROVIDERS)[number];
/** The most versions one list answers (the provider's first page, newest first). */
export const MAX_LISTED_CLOUD_VERSIONS = 200;
/** How long a started connection waits for the provider's answer. */
export const CLOUD_CONNECT_LIFETIME_MS = 10 * 60 * 1000;

const END = "(?![\\s\\S])";
const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
/** isDocumentId: 1 to 256 code points, trimmed, no control character (as import.ts). */
const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)${END}`,
});
const Provider = Type.Union(CLOUD_IMPORT_PROVIDERS.map((provider) => Type.Literal(provider)));
const ID_PART = "[A-Za-z0-9!._-]{1,256}";
/**
 * The picked file: Google Drive's file id, or Microsoft Graph's
 * `{driveId}:{itemId}` (OneDrive and SharePoint alike). The other form for a
 * provider is 422 invalid_input.
 */
export const CLOUD_FILE_REF_PATTERN = `^${ID_PART}(?::${ID_PART})?${END}`;
export const CLOUD_VERSION_ID_PATTERN = `^[A-Za-z0-9!._:-]{1,256}${END}`;
/** A local path of the web application: "/", then no "/" or "\\" and no fragment. */
export const CLOUD_RETURN_PATH_PATTERN = `^/(?![/\\\\])[A-Za-z0-9._~!$&'()*+,;=:@%/?-]{0,511}${END}`;
const FileRef = Type.String({ pattern: CLOUD_FILE_REF_PATTERN });
const VersionId = Type.String({ pattern: CLOUD_VERSION_ID_PATTERN });
const Instant = Type.String({
  pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z${END}`,
});
/** A whole UTC minute, as the manifest's savedAt (M10). */
const WholeMinute = Type.String({ pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:00\\.000Z${END}` });

const workParams = closed({ documentId: WorkId, provider: Provider });
const providerParams = closed({ provider: Provider });
const OFF = error(503, "cloud_import_disabled");
const NOT_CONNECTED = error(409, "cloud_not_connected");

export const cloudImportsProvidersGet = defineRoute({
  id: "cloud-imports.providers.get",
  method: "GET",
  path: "/api/v1/cloud-imports/providers",
  inventory: "app/api/cloud-imports/providers/route.ts",
  access: "signed_in",
  summary:
    "The cloud providers whose saved versions a student may import: microsoft (OneDrive and SharePoint) and google (Google Drive), always both, in this order. enabled is false while the server has no OAuth client for the provider (then every other cloud-import route of it is 503 cloud_import_disabled). connected is true while this session holds an access token of the provider. Reads only whether the session is live and writes nothing.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the providers and whether each is on and connected",
      body: closed({
        providers: Type.Array(
          closed({ provider: Provider, enabled: Type.Boolean(), connected: Type.Boolean() }),
          { minItems: CLOUD_IMPORT_PROVIDERS.length, maxItems: CLOUD_IMPORT_PROVIDERS.length },
        ),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(503, "unavailable")],
});

export const workCloudImportsConnectPost = defineRoute({
  id: "work.cloud-imports.connect.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/cloud-imports/{provider}/connect",
  inventory: "app/api/works/[documentId]/cloud-imports/[provider]/connect/route.ts",
  access: "student_owner",
  summary:
    "The student owner starts delegated read access to the provider for this work: {returnPath} as application/json, a local path of the web application (one whose dot segments resolve outside it is 422 invalid_input). 200 gives authorizationUrl, the provider's consent page (authorization code with PKCE S256, the narrowest read scope, no offline access), to open within 10 minutes (expiresAt). The provider returns the browser to cloud-imports.callback.get. An assignment without import allowed or a submitted work is 403 import_not_allowed; a teacher, another's, an unknown or a malformed work is 404; after that gate, a provider without an OAuth client is 503 cloud_import_disabled.",
  request: {
    params: workParams,
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({ returnPath: Type.String({ pattern: CLOUD_RETURN_PATH_PATTERN }) }),
  },
  responses: [
    {
      status: 200,
      description: "the provider's consent page to open",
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
    error(403, "import_not_allowed"),
    error(404, "not_found"),
    OFF,
    error(503, "unavailable"),
  ],
});

export const cloudImportsCallbackGet = defineRoute({
  id: "cloud-imports.callback.get",
  method: "GET",
  path: "/api/v1/cloud-imports/{provider}/callback",
  inventory: "app/api/cloud-imports/[provider]/callback/route.ts",
  access: "signed_in",
  summary:
    "Return from the provider's consent page, a browser navigation. The state must be one this server gave to the same session less than 10 minutes ago, once; the code is exchanged with its PKCE verifier and the access token stays on the server, in memory, bound to the session. Always a 303 to the returnPath of the connection with cloudImport=connected or cloudImport=failed added (refused consent, a wrong, used or expired state, another session, a failed exchange); without a usable state the 303 goes to /. Nothing of the provider's answer reaches the location or a log.",
  request: {
    params: providerParams,
    // Open on purpose: the provider adds its own parameters (session_state, scope, iss).
    query: Type.Object({
      code: Type.Optional(Type.String({ maxLength: 4096 })),
      state: Type.Optional(Type.String({ maxLength: 512 })),
      error: Type.Optional(Type.String({ maxLength: 512 })),
    }),
  },
  responses: [{ status: 303, description: "back to the application", headers: ["location"] }],
  errors: [error(503, "unavailable", "html")],
});

export const workCloudImportsVersionsGet = defineRoute({
  id: "work.cloud-imports.versions.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/cloud-imports/{provider}/versions",
  inventory: "app/api/works/[documentId]/cloud-imports/[provider]/versions/route.ts",
  access: "student_owner",
  summary:
    "The saved versions of the one file the student picked (?fileRef: the Google Drive file id, or {driveId}:{itemId} for Microsoft), as the provider lists them, newest first, at most 200: versionId, savedAt (the provider's time cut to the whole UTC minute) and byteLength or null. complete is always false: the list never claims there are no other versions. For a file stored in Google Drive (not a Google document), only the revisions Drive lets be read are listed: those kept forever and the current one. Only while the work takes an import (403 import_not_allowed); a teacher, another's, an unknown or a malformed work, and a file the provider does not show to this access, are 404. Without a token of the provider in this session, or one the provider no longer accepts, 409 cloud_not_connected. Nothing is stored.",
  request: {
    params: workParams,
    query: closed({ fileRef: FileRef }),
  },
  responses: [
    {
      status: 200,
      description: "the versions the provider listed",
      body: closed({
        provider: Provider,
        fileRef: FileRef,
        versions: Type.Array(
          closed({
            versionId: VersionId,
            savedAt: WholeMinute,
            byteLength: Type.Union([
              Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
              Type.Null(),
            ]),
          }),
          { maxItems: MAX_LISTED_CLOUD_VERSIONS },
        ),
        complete: Type.Literal(false),
      }),
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(422, "invalid_input"),
    error(403, "import_not_allowed"),
    error(404, "not_found"),
    NOT_CONNECTED,
    OFF,
    error(503, "unavailable"),
  ],
});

const previewOf = workImportsPost.responses[0].body.properties;

export const workCloudImportsVersionsPost = defineRoute({
  id: "work.cloud-imports.versions.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/cloud-imports/{provider}/versions",
  inventory: "app/api/works/[documentId]/cloud-imports/[provider]/versions/route.ts",
  access: "student_owner",
  summary:
    "The student owner imports one saved version: {fileRef, versionId} as application/json. The server reads that version from the provider (a Google document as its DOCX export), at most 2 MiB, as a DOCX within the import limits, and builds the manifest ductus-import-manifest-v1 with importKind cloud-version and savedAt. 201 is the same preview as work.imports.post (source import, evidenceKind imported, fileFormat docx, fileName null: no name from the provider is kept) with importKind and savedAt; confirm it with work.imports.confirm.post. A version above the limit is 413 body_too_large, one that is not a usable DOCX 422 invalid_document. Refusals as work.cloud-imports.versions.get.",
  request: {
    params: workParams,
    contentType: "application/json",
    maxBodyBytes: 2048,
    body: closed({
      fileRef: FileRef,
      versionId: VersionId,
      requestKey: RequestKeyKeptWithRecord,
    }),
  },
  responses: [
    {
      status: 201,
      description: "the preview of the imported version, waiting for the student's confirmation",
      body: closed({
        importId: Type.String({ pattern: UUID_V4_PATTERN }),
        manifestSha256: Type.String({ pattern: SHA256_HEX_PATTERN }),
        source: Type.Literal("import"),
        evidenceKind: Type.Literal("imported"),
        importKind: Type.Literal("cloud-version"),
        fileFormat: Type.Literal("docx"),
        content: previewOf.content,
        traces: Type.Array(ImportTraceV1, { maxItems: IMPORT_TRACE_KINDS_V1.length }),
        rawByteLength: Type.Integer({ minimum: 1, maximum: MAX_IMPORT_RAW_BYTES }),
        fileName: Type.Null(),
        savedAt: WholeMinute,
        baseRevision: previewOf.baseRevision,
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
    error(422, "invalid_document"),
    error(403, "import_not_allowed"),
    error(404, "not_found"),
    NOT_CONNECTED,
    OFF,
    error(503, "unavailable"),
  ],
});

export const cloudImportsDisconnectPost = defineRoute({
  id: "cloud-imports.disconnect.post",
  method: "POST",
  path: "/api/v1/cloud-imports/{provider}/disconnect",
  inventory: "app/api/cloud-imports/[provider]/disconnect/route.ts",
  access: "signed_in",
  summary:
    "Withdraws the delegated access of this session to the provider: the server forgets the access token at once and asks the provider to revoke it where the provider offers that (Google); an empty body. 204 also when nothing was connected or the provider is off.",
  request: { params: providerParams },
  responses: [{ status: 204, description: "the access is withdrawn" }],
  errors: [...MUTATION_GUARD, error(401, "unauthorized"), error(503, "unavailable")],
});

// PROC-DRIVE-SRV (Ustav C-14 t. 2, C-45; contract docs/contracts/milestone-cloud-import-v1.md,
// migration 20261222170000_milestone_version_cloud_source.sql): the student imports saved
// versions of the one picked file as versions of the work against a milestone (PROC-KT-SRV),
// each with the provider and the provider's time beside it. The access token is used once:
// the server forgets it when the import starts and asks the provider to revoke it when the
// import ends, whatever the outcome. Each version is then confirmed with
// work.milestone-versions.confirm.post, as an uploaded one.

/** The most versions one cloud import reads (each at most 2 MiB). */
export const MAX_CLOUD_MILESTONE_VERSIONS = 10;

export const workCloudImportsMilestoneVersionsPost = defineRoute({
  id: "work.cloud-imports.milestone-versions.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/cloud-imports/{provider}/milestones/{milestoneId}/versions",
  inventory:
    "app/api/works/[documentId]/cloud-imports/[provider]/milestones/[milestoneId]/versions/route.ts",
  access: "student_owner",
  summary:
    "The student owner imports saved versions of the one picked file as versions of the work against a milestone of its assignment: {fileRef, versionIds} as application/json, 1 to 10 distinct versionIds (a repeated one is 422 invalid_input) of work.cloud-imports.versions.get. The server reads every version from the provider (a Google document as its DOCX export), each at most 2 MiB and a DOCX or ODT the import readers accept, and only then keeps them all, or none. The access token of this session is forgotten when the import starts and the provider is asked to revoke it when the import ends, on success and on failure: a second import needs a new connection. 201 lists every version in the order asked, as the preview of work.milestone-versions.post (source import, evidenceKind imported) with provider and providerSavedAt, the provider's time cut to the whole UTC minute; confirm each with work.milestone-versions.confirm.post. No file name, file id or account of the provider is kept. A version above the limit is 413 body_too_large, one that is not a usable document 422 invalid_document. A submitted work is 403 import_not_allowed, and nothing is kept; as for an uploaded milestone version, whether the assignment allows an import into the editor does not decide here. A teacher, another's, an unknown or a malformed work, a milestone of another assignment and a file or version the provider does not show to this access are 404. Without a token of the provider in this session, or one the provider no longer accepts, 409 cloud_not_connected.",
  request: {
    params: closed({ documentId: WorkId, provider: Provider, milestoneId: WorkMilestoneId }),
    contentType: "application/json",
    maxBodyBytes: 4096,
    // A repeated versionId is the route's 422 invalid_input: TypeBox checks uniqueItems with a
    // hash the generated validator does not carry.
    body: closed({
      fileRef: FileRef,
      versionIds: Type.Array(VersionId, { minItems: 1, maxItems: MAX_CLOUD_MILESTONE_VERSIONS }),
      requestKey: RequestKeyOfCloudMilestoneImport,
    }),
  },
  responses: [
    {
      status: 201,
      description:
        "the previews of the imported versions, each waiting for the student's confirmation",
      body: closed({
        versions: Type.Array(
          closed({
            versionId: Type.String({ pattern: UUID_V4_PATTERN }),
            milestoneId: WorkMilestoneId,
            contentSha256: Type.String({ pattern: SHA256_HEX_PATTERN }),
            source: Type.Literal("import"),
            evidenceKind: Type.Literal("imported"),
            provider: Provider,
            providerSavedAt: WholeMinute,
            fileFormat: Type.Union([Type.Literal("docx"), Type.Literal("odt")]),
            content: ImportContentV2,
            rawByteLength: Type.Integer({ minimum: 1, maximum: MAX_IMPORT_RAW_BYTES }),
            expiresAt: Instant,
          }),
          { minItems: 1, maxItems: MAX_CLOUD_MILESTONE_VERSIONS },
        ),
      }),
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(422, "invalid_document"),
    error(403, "import_not_allowed"),
    error(404, "not_found"),
    NOT_CONNECTED,
    OFF,
    error(503, "unavailable"),
  ],
});

export const workMilestoneVersionsCloudSourceGet = defineRoute({
  id: "work.milestone-versions.cloud-source.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/milestone-versions/{versionId}/cloud-source",
  inventory: "app/api/works/[documentId]/milestone-versions/[versionId]/cloud-source/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "Where a version of the work was imported from: provider (google, which the interface labels as imported from Google Drive) and providerSavedAt, the time the provider states for that version, to the whole UTC minute (C-14 t. 2, C-45). It is the provider's statement, not proof of authorship, and no score, threshold, colour or mark. The student owner reads it for every own version, also before confirming or sending it; a teacher of the assignment only for a version sent for review, with the same fields (C-4). A version not imported from a cloud drive, another's, an unknown or a malformed work or version are the same 404.",
  request: {
    params: closed({ documentId: WorkId, versionId: Type.String({ pattern: UUID_V4_PATTERN }) }),
  },
  responses: [
    {
      status: 200,
      description: "the provider and the provider's time of the version",
      body: closed({
        versionId: Type.String({ pattern: UUID_V4_PATTERN }),
        source: Type.Literal("import"),
        provider: Provider,
        providerSavedAt: WholeMinute,
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const cloudImportRoutes = [
  cloudImportsProvidersGet,
  workCloudImportsConnectPost,
  cloudImportsCallbackGet,
  workCloudImportsVersionsGet,
  workCloudImportsVersionsPost,
  cloudImportsDisconnectPost,
  workCloudImportsMilestoneVersionsPost,
  workMilestoneVersionsCloudSourceGet,
] as const;
