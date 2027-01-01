// SRV-GDOCS (contract server/contracts/routes/gdocs.ts): whether Google Docs
// is on for the session, the consent that is not bound to one work, and the
// export of a saved version of a work as a new Google document. The HTTP edge
// only. The rules of the upload are pure, in server/domain/gdocs (re-exported
// by server/database); the consent page and the code exchange are the cloud
// drive port's (external/cloud-drive, scope drive.file); the token lives in
// the cloud import's in-memory store (cloud-import/store.ts), bound to the
// session, shared with the import so the student connects once, and never
// reaches the browser, a log or an error. The feature is off while the switch
// GDOCS_ENABLED is false, the server has no Google OAuth client, APP_ORIGIN is
// missing or the institution did not turn the Google source on.
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  CLOUD_CONNECT_LIFETIME_MS,
  isWorkId,
  ROUTES,
  workIdFromPath,
} from "../../contracts/index.ts";
import {
  createActorReader,
  createWorkExportFormatReader,
  createWorkExportReader,
  GDOCS_ENABLED,
  GDOCS_UPLOAD_URL,
  gdocsExportName,
  gdocsUploadBody,
  gdocsUploadOutcome,
  MAX_GDOCS_UPLOAD_BYTES,
  type ActorReader,
  type GdocsUploadOutcome,
  type WithActor,
  type WorkExportFormatReader,
  type WorkExportReader,
} from "../../database/index.ts";
import { pageSetupOf, renderWorkDocx, styledCitations } from "../../downloads/index.ts";
import {
  cloudDriveConfigOf,
  createCloudDrive,
  readInstitutionImportSources,
  type CloudDrive,
  type CloudDriveFetch,
  type InstitutionImportSources,
} from "../../external/cloud-drive/index.ts";
import { hashSessionToken, liveSessionTokenFromCookie } from "../../session/index.ts";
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
import { localReturnPath, type CloudSessionStore } from "../cloud-import/index.ts";
import { MERLIN_LABELS } from "../merlin-roster/index.ts";

const find = (id: string) => {
  const found = ROUTES.find((route) => route.id === id);
  if (found === undefined) throw new Error(`no contract ${id}`);
  return found;
};
const STATUS_CONTRACT = find("gdocs.status.get");
const CONNECT_CONTRACT = find("gdocs.connect.post");
const EXPORT_CONTRACT = find("work.gdocs-export.post");
const BODY_TIMEOUT_MS = 15_000;
/** The longest the upload to Drive may take, conversion included. */
export const GDOCS_UPLOAD_TIMEOUT_MS = 30_000;
/** Drive's answer is a few fields; a longer one is not read. */
const MAX_ANSWER_BYTES = 64 * 1024;
const GOOGLE = "google";

/** The upload of one DOCX with the session's token; the outcome, never the token, comes back. */
export type GdocsUpload = (
  accessToken: string,
  name: string,
  docx: Uint8Array,
) => Promise<GdocsUploadOutcome>;

export type GdocsDeps = {
  readonly enabled: boolean;
  readonly actors: Pick<ActorReader, "currentActorWithInstitution">;
  readonly sources: InstitutionImportSources;
  readonly drive: Pick<CloudDrive, "enabled" | "authorizationUrl">;
  readonly store: CloudSessionStore;
  readonly read: WorkExportReader;
  /** The rules and the citation style of the work, as for its Word export (DAN-1678). */
  readonly format: WorkExportFormatReader;
  readonly upload: GdocsUpload;
  /** APP_ORIGIN: the redirect URI is built from it; without it the feature is off. */
  readonly appOrigin: string | null;
  readonly now?: () => number;
  readonly secret?: () => string;
};

const sessionKeyOf = (token: string) => hashSessionToken(token).toString("hex");

const isJson = (types: string[] | undefined) =>
  types?.length === 1 && types[0]?.split(";")[0]?.trim().toLowerCase() === "application/json";

/** The upload over the given fetch: one multipart request, bounded in time and answer size. */
export function createGdocsUpload(fetch: CloudDriveFetch): GdocsUpload {
  return async (accessToken, name, docx) => {
    const { contentType, body } = gdocsUploadBody({
      name,
      docx,
      boundary: `ductura-${randomBytes(18).toString("base64url")}`,
    });
    let answer: Response;
    try {
      answer = await fetch(GDOCS_UPLOAD_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${accessToken}`, "content-type": contentType },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(GDOCS_UPLOAD_TIMEOUT_MS),
      });
    } catch {
      return { ok: false, reason: "unavailable" };
    }
    if (answer.status !== 200) {
      await answer.body?.cancel().catch(() => undefined);
      return gdocsUploadOutcome(answer.status, null);
    }
    const bytes = await boundedBytes(answer, MAX_ANSWER_BYTES);
    if (bytes === null) return { ok: false, reason: "unavailable" };
    try {
      return gdocsUploadOutcome(200, await new Response(bytes).json());
    } catch {
      return { ok: false, reason: "unavailable" };
    }
  };
}

/**
 * The body of an answer, read chunk by chunk and cancelled once it passes
 * `max` bytes (declared or counted); null when too large or broken.
 */
async function boundedBytes(answer: Response, max: number): Promise<Uint8Array | null> {
  const declared = Number(answer.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > max) {
    await answer.body?.cancel().catch(() => undefined);
    return null;
  }
  const reader = answer.body?.getReader();
  if (reader === undefined) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

export function createGdocsRoutes(deps: GdocsDeps): Route[] {
  const now = deps.now ?? Date.now;
  const secret = deps.secret ?? (() => randomBytes(32).toString("base64url"));
  const redirectUri = `${deps.appOrigin ?? ""}/api/v1/cloud-imports/${GOOGLE}/callback`;

  /**
   * The live session's token and whether the feature is on for it; undefined
   * once 401 or 503 was answered.
   */
  const session = async (
    request: IncomingMessage,
    response: ServerResponse,
    id: string,
  ): Promise<{ token: string; on: boolean } | undefined> => {
    const token = liveSessionTokenFromCookie(request.headers.cookie);
    if (token === undefined) return void refuse(response, 401, "unauthorized");
    try {
      const actor = await deps.actors.currentActorWithInstitution(token);
      if (actor.userId === null) return void sendProblem(response, 401, "unauthorized");
      const on =
        deps.enabled &&
        deps.appOrigin !== null &&
        deps.drive.enabled(GOOGLE) &&
        deps.sources.isOn(actor.institutionSlug, GOOGLE);
      return { token, on };
    } catch (error) {
      reportServerError("route", error, requestIdOf(response), id);
      return void sendProblem(response, 503, "unavailable");
    }
  };

  /** A JSON body checked against the contract; undefined once refused. */
  const jsonBody = async (
    request: IncomingMessage,
    response: ServerResponse,
    contract: typeof CONNECT_CONTRACT,
  ): Promise<unknown> => {
    if (!isJson(request.headersDistinct["content-type"])) {
      return void refuse(response, 415, "unsupported_media_type");
    }
    const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes!, BODY_TIMEOUT_MS);
    if (!raw.ok) return void refuse(response, raw.status, raw.reason);
    const json = parseJson(raw.bytes);
    if (!json.ok) return void sendProblem(response, 400, "invalid_json");
    if (!Value.Check(contract.request.body!, json.value)) {
      return void sendProblem(response, 422, "invalid_input");
    }
    return json.value;
  };

  const status: Route = {
    contract: STATUS_CONTRACT,
    async handle(request, response) {
      const scope = await session(request, response, STATUS_CONTRACT.id);
      if (scope === undefined) return;
      const connected =
        scope.on && deps.store.token(sessionKeyOf(scope.token), GOOGLE, now()) !== undefined;
      return sendJson(response, 200, { enabled: scope.on, connected });
    },
  };

  const connect: Route = {
    contract: CONNECT_CONTRACT,
    async handle(request, response) {
      if (liveSessionTokenFromCookie(request.headers.cookie) === undefined)
        return refuse(response, 401, "unauthorized");
      const body = (await jsonBody(request, response, CONNECT_CONTRACT)) as
        { returnPath: string } | undefined;
      if (body === undefined) return;
      const returnPath = localReturnPath(body.returnPath);
      if (returnPath === null) return sendProblem(response, 422, "invalid_input");
      const scope = await session(request, response, CONNECT_CONTRACT.id);
      if (scope === undefined) return;
      if (!scope.on) return sendProblem(response, 503, "gdocs_disabled");
      try {
        const state = secret();
        const codeVerifier = secret();
        const expiresAt = now() + CLOUD_CONNECT_LIFETIME_MS;
        deps.store.startConnect(
          state,
          {
            sessionKey: sessionKeyOf(scope.token),
            provider: GOOGLE,
            codeVerifier,
            returnPath,
            expiresAt,
          },
          now(),
        );
        return sendJson(response, 200, {
          authorizationUrl: deps.drive.authorizationUrl(GOOGLE, {
            state,
            codeVerifier,
            redirectUri,
          }),
          expiresAt: new Date(expiresAt).toISOString(),
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CONNECT_CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };

  const exportRoute: Route = {
    contract: EXPORT_CONTRACT,
    async handle(request, response, params) {
      if (liveSessionTokenFromCookie(request.headers.cookie) === undefined)
        return refuse(response, 401, "unauthorized");
      const documentId = workIdFromPath(params?.documentId ?? "");
      if (documentId === null || !isWorkId(documentId)) {
        return refuse(response, 404, "not_found");
      }
      const body = (await jsonBody(request, response, EXPORT_CONTRACT)) as
        { versionId?: string } | undefined;
      if (body === undefined) return;
      const revision = body.versionId === undefined ? null : Number(body.versionId);
      if (revision !== null && !Number.isSafeInteger(revision)) {
        return sendProblem(response, 422, "invalid_input");
      }
      const scope = await session(request, response, EXPORT_CONTRACT.id);
      if (scope === undefined) return;
      if (!scope.on) return sendProblem(response, 503, "gdocs_disabled");
      const sessionKey = sessionKeyOf(scope.token);
      // The connection is checked before the work is read, so a teacher's
      // access log gets no row for an export that cannot happen.
      const accessToken = deps.store.token(sessionKey, GOOGLE, now());
      if (accessToken === undefined) return sendProblem(response, 409, "cloud_not_connected");
      try {
        // The submission the export follows is noted before the text and checked after it.
        const formatOf = await deps.format(scope.token, documentId, revision);
        const source = await deps.read(scope.token, documentId, revision);
        if (source.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (source.status === "not_found") return sendProblem(response, 404, "not_found");
        if (source.status === "invalid_input") return sendProblem(response, 422, "invalid_input");
        if (source.status !== "found") return sendProblem(response, 503, "unavailable");
        const { faculty, citationStyle, citationSpec, printVersion, fields, dateHidden } =
          await formatOf(source.kind);
        const docx = renderWorkDocx({
          body: source.body,
          revision: source.revision,
          savedAt: source.savedAt,
          dateHidden,
          labels: MERLIN_LABELS.exportLabels,
          pageSetup: pageSetupOf(faculty, "word", printVersion),
          citations: styledCitations(citationStyle, undefined, citationSpec),
          fields,
        });
        if (docx.status === "unreadable") return sendProblem(response, 503, "unavailable");
        if (docx.bytes.byteLength > MAX_GDOCS_UPLOAD_BYTES)
          return sendProblem(response, 413, "body_too_large");
        const uploaded = await deps.upload(
          accessToken,
          gdocsExportName("Ductura", source.revision),
          docx.bytes,
        );
        if (!uploaded.ok) {
          if (uploaded.reason === "not_connected") {
            deps.store.dropToken(sessionKey, GOOGLE);
            return sendProblem(response, 409, "cloud_not_connected");
          }
          return sendProblem(response, 503, "unavailable");
        }
        return sendJson(response, 200, {
          fileId: uploaded.fileId,
          documentUrl: uploaded.documentUrl,
          revision: source.revision,
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), EXPORT_CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };

  return [status, connect, exportRoute];
}

/**
 * The three routes over main's withActor, the environment's Google client,
 * the given fetch and the cloud import's store (one per process, so the
 * import and the export share the session's connection).
 */
export function createGdocsRoutesFor(
  main: { withActor: WithActor },
  env: Readonly<Record<string, string | undefined>>,
  options: {
    readonly fetch: CloudDriveFetch;
    readonly appOrigin: string | null;
    readonly store: CloudSessionStore;
    /** The institutions' switches; read from config/faculties when not given. */
    readonly sources?: InstitutionImportSources;
    /** Tests turn the switch on; production keeps GDOCS_ENABLED. */
    readonly enabled?: boolean;
  },
): Route[] {
  return createGdocsRoutes({
    enabled: options.enabled ?? GDOCS_ENABLED,
    actors: createActorReader(main.withActor),
    sources: options.sources ?? readInstitutionImportSources(resolve("config/faculties")),
    drive: createCloudDrive(cloudDriveConfigOf(env), options.fetch),
    store: options.store,
    read: createWorkExportReader(main.withActor),
    format: createWorkExportFormatReader(main.withActor),
    upload: createGdocsUpload(options.fetch),
    appOrigin: options.appOrigin,
  });
}
