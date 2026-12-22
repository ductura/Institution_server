// The import of a saved cloud version (F4-PM2-R21-SRV, M8.11; D-198 t. 1 and
// t. 5; contract server/contracts/routes/cloud-import.ts). The HTTP edge only:
// a live session cookie (401), the work id decoded once by workIdFromPath, the
// provider, the media type, the bounded body and its shape. On a work route
// the database gate of the import comes first, so a work that does not take
// an import (403) or is not the caller's (404) answers so whatever the
// provider; then a provider without an OAuth client (or not approved, see
// external/cloud-drive/config.ts) is 503 cloud_import_disabled, before the
// provider is asked. The access token stays in the in-memory store (store.ts), bound to
// the session; it never reaches the browser, a log or an error. The version
// enters through the same reader, manifest and RPC as a file upload, marked
// importKind cloud-version and evidence kind imported, and is confirmed with
// work.imports.confirm.post.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  CLOUD_CONNECT_LIFETIME_MS,
  CLOUD_IMPORT_PROVIDERS,
  IMPORT_PENDING_LIFETIME_MS,
  IMPORT_READ_LIMITS,
  isWorkId,
  MAX_IMPORT_RAW_BYTES,
  ROUTES,
  UUID_V4_PATTERN,
  workIdFromPath,
  type CloudImportProvider,
} from "../../contracts/index.ts";
import {
  createActorReader,
  createImports,
  createMilestoneCloudSources,
  type ActorReader,
  type CloudMilestoneVersionInput,
  type KeptCloudMilestoneVersion,
  type ImportRefusal,
  type Imports,
  type MilestoneCloudSources,
  type WithActor,
} from "../../database/index.ts";
import {
  cloudDriveConfigOf,
  createCloudDrive,
  type CloudDrive,
  type CloudDriveFetch,
  readInstitutionImportSources,
  type CloudRefusal,
  type InstitutionImportSources,
} from "../../external/cloud-drive/index.ts";
import { prepareDocxImport, requestIds, seededUuid } from "../../import/index.ts";
import { hashSessionToken, liveSessionTokenFromCookie } from "../../session/index.ts";
import {
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendHtmlProblem,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";
import { readVersion } from "../import/index.ts";

import { createCloudSessionStore, type CloudSessionStore } from "./store.ts";

export { createCloudSessionStore, type CloudSessionStore } from "./store.ts";
/** The start-up problems of the cloud-import variables, by name only (server.ts). */
export { cloudDriveProblems as cloudImportProblems } from "../../external/cloud-drive/index.ts";

const find = (id: string) => {
  const found = ROUTES.find((route) => route.id === id);
  if (found === undefined) throw new Error(`no contract ${id}`);
  return found;
};
const PROVIDERS_CONTRACT = find("cloud-imports.providers.get");
const CONNECT_CONTRACT = find("work.cloud-imports.connect.post");
const CALLBACK_CONTRACT = find("cloud-imports.callback.get");
const VERSIONS_CONTRACT = find("work.cloud-imports.versions.get");
const READ_CONTRACT = find("work.cloud-imports.versions.post");
const DISCONNECT_CONTRACT = find("cloud-imports.disconnect.post");
const MILESTONE_IMPORT_CONTRACT = find("work.cloud-imports.milestone-versions.post");
const CLOUD_SOURCE_CONTRACT = find("work.milestone-versions.cloud-source.get");
const BODY_TIMEOUT_MS = 15_000;
const UUID_V4 = new RegExp(UUID_V4_PATTERN, "u");
/** A milestone id as the contract takes it (WorkMilestoneId): any case, kept lower case. */
const MILESTONE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** One prepared version as the import answers it, the same for the first request and a repeat. */
const preparedVersion = (
  version: KeptCloudMilestoneVersion,
  milestoneId: string,
  content: unknown,
) => ({
  versionId: version.versionId,
  milestoneId,
  contentSha256: version.contentSha256,
  source: "import",
  evidenceKind: "imported",
  provider: version.provider,
  providerSavedAt: version.providerSavedAt,
  fileFormat: version.fileFormat,
  content,
  rawByteLength: version.rawByteLength,
  // Each version expires from its own prepare time, as confirm enforces.
  expiresAt: new Date(Date.parse(version.preparedAt) + IMPORT_PENDING_LIFETIME_MS).toISOString(),
});
/** A token is dropped this long before the provider's own end. */
const TOKEN_SKEW_MS = 60_000;
const CALLBACK_PAGE = '<!doctype html><html lang="hr"><title>Ductura</title></html>';

export type CloudImportDeps = {
  readonly imports: Imports;
  /** The versions imported against a milestone, with their provider (PROC-DRIVE-SRV); without it those routes are 503. */
  readonly milestones?: MilestoneCloudSources;
  /** Whether the session is live, for the routes without a work (app.current_actor()). */
  readonly actors: Pick<ActorReader, "currentActor" | "currentActorWithInstitution">;
  /** The institution's own switch per source (default off); a source needs it and the client. */
  readonly sources: InstitutionImportSources;
  readonly drive: CloudDrive;
  readonly store: CloudSessionStore;
  /** APP_ORIGIN: the redirect URI is built from it; without it every provider is off. */
  readonly appOrigin: string | null;
  readonly now?: () => number;
  /** A fresh URL-safe secret (state and PKCE verifier); tests pass their own. */
  readonly secret?: () => string;
};

const providerOf = (value: string | undefined): CloudImportProvider | null =>
  (CLOUD_IMPORT_PROVIDERS as readonly string[]).includes(value ?? "")
    ? (value as CloudImportProvider)
    : null;

const isJson = (types: string[] | undefined) =>
  types?.length === 1 && types[0]?.split(";")[0]?.trim().toLowerCase() === "application/json";

const sessionKeyOf = (token: string) => hashSessionToken(token).toString("hex");

const queryOf = (request: IncomingMessage) =>
  new URL(request.url ?? "/", "http://localhost").searchParams;

/** A query as one value per name; null when a name is repeated. */
function singleQuery(request: IncomingMessage): Record<string, string> | null {
  const query: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [name, value] of queryOf(request)) {
    if (Object.hasOwn(query, name)) return null;
    query[name] = value;
  }
  return query;
}

const LOCAL = "http://localhost";

/**
 * The local path a return path resolves to, as the browser will read it, or
 * null when it would leave the application: a dot segment can turn
 * "/a/..//host" into the scheme-relative "//host".
 */
export function localReturnPath(path: string): string | null {
  let target: URL;
  try {
    target = new URL(path, LOCAL);
  } catch {
    return null;
  }
  const local = `${target.pathname}${target.search}`;
  if (target.origin !== LOCAL || !local.startsWith("/") || /^\/[/\\]/u.test(local)) return null;
  return new URL(local, LOCAL).origin === LOCAL ? local : null;
}

function refusalOf(response: ServerResponse, status: ImportRefusal["status"]): void {
  if (status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (status === "not_found") return sendProblem(response, 404, "not_found");
  if (status === "invalid") return sendProblem(response, 422, "invalid_input");
  return sendProblem(response, 503, "unavailable");
}

export function createCloudImportRoutes(deps: CloudImportDeps): Route[] {
  const now = deps.now ?? Date.now;
  const secret = deps.secret ?? (() => randomBytes(32).toString("base64url"));
  const enabled = (provider: CloudImportProvider) =>
    deps.appOrigin !== null && deps.drive.enabled(provider);
  /** The institution of the live session turned the source on; false for a closed session. */
  const institutionAllows = async (token: string, provider: CloudImportProvider) => {
    const actor = await deps.actors.currentActorWithInstitution(token);
    return actor.userId !== null && deps.sources.isOn(actor.institutionSlug, provider);
  };
  const redirectUri = (provider: CloudImportProvider) =>
    `${deps.appOrigin ?? ""}/api/v1/cloud-imports/${provider}/callback`;

  /** The provider's refusal as the route's answer; a refused token is forgotten. */
  const answerRefusal = (
    response: ServerResponse,
    reason: CloudRefusal,
    sessionKey: string,
    provider: CloudImportProvider,
  ): void => {
    if (reason === "not_connected") {
      deps.store.dropToken(sessionKey, provider);
      return sendProblem(response, 409, "cloud_not_connected");
    }
    if (reason === "not_found") return sendProblem(response, 404, "not_found");
    if (reason === "invalid") return sendProblem(response, 422, "invalid_input");
    if (reason === "too_large") return sendProblem(response, 413, "body_too_large");
    return sendProblem(response, 503, "unavailable");
  };

  /** A live session's token, or undefined once 401 (or 503) was answered. */
  const liveToken = async (
    request: IncomingMessage,
    response: ServerResponse,
    id: string,
  ): Promise<string | undefined> => {
    const token = liveSessionTokenFromCookie(request.headers.cookie);
    if (token === undefined) return void refuse(response, 401, "unauthorized");
    try {
      if ((await deps.actors.currentActor(token)).userId !== null) return token;
    } catch (error) {
      reportServerError("route", error, requestIdOf(response), id);
      return void sendProblem(response, 503, "unavailable");
    }
    return void sendProblem(response, 401, "unauthorized");
  };

  /** Session, work and provider of a work route; undefined once refused. */
  const workScope = (
    request: IncomingMessage,
    response: ServerResponse,
    params: Readonly<Record<string, string>> | undefined,
  ) => {
    const token = liveSessionTokenFromCookie(request.headers.cookie);
    if (token === undefined) return void refuse(response, 401, "unauthorized");
    const documentId = workIdFromPath(params?.documentId ?? "");
    const provider = providerOf(params?.provider);
    if (documentId === null || !isWorkId(documentId) || provider === null) {
      return void refuse(response, 404, "not_found");
    }
    return { token, documentId, provider };
  };

  /** The import gate of the work; true when the caller may go on. */
  const gate = async (response: ServerResponse, token: string, documentId: string) => {
    const answer = await deps.imports.gate(token, documentId);
    if (answer.status === "allowed") return true;
    if (answer.status === "not_allowed") sendProblem(response, 403, "import_not_allowed");
    else refusalOf(response, answer.status);
    return false;
  };

  /** A JSON body checked against `schema`; undefined once refused. */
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

  const providers: Route = {
    contract: PROVIDERS_CONTRACT,
    async handle(request, response) {
      const token = await liveToken(request, response, PROVIDERS_CONTRACT.id);
      if (token === undefined) return;
      try {
        const sessionKey = sessionKeyOf(token);
        const actor = await deps.actors.currentActorWithInstitution(token);
        const on = (provider: CloudImportProvider) =>
          enabled(provider) &&
          actor.userId !== null &&
          deps.sources.isOn(actor.institutionSlug, provider);
        return sendJson(response, 200, {
          providers: CLOUD_IMPORT_PROVIDERS.map((provider) => ({
            provider,
            enabled: on(provider),
            connected: on(provider) && deps.store.token(sessionKey, provider, now()) !== undefined,
          })),
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), PROVIDERS_CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };

  const connect: Route = {
    contract: CONNECT_CONTRACT,
    async handle(request, response, params) {
      const scope = workScope(request, response, params);
      if (scope === undefined) return;
      const body = (await jsonBody(request, response, CONNECT_CONTRACT)) as
        { returnPath: string } | undefined;
      if (body === undefined) return;
      const returnPath = localReturnPath(body.returnPath);
      if (returnPath === null) return sendProblem(response, 422, "invalid_input");
      try {
        if (!(await gate(response, scope.token, scope.documentId))) return;
        if (!enabled(scope.provider) || !(await institutionAllows(scope.token, scope.provider)))
          return sendProblem(response, 503, "cloud_import_disabled");
        const state = secret();
        const codeVerifier = secret();
        const expiresAt = now() + CLOUD_CONNECT_LIFETIME_MS;
        deps.store.startConnect(
          state,
          {
            sessionKey: sessionKeyOf(scope.token),
            provider: scope.provider,
            codeVerifier,
            returnPath,
            expiresAt,
          },
          now(),
        );
        return sendJson(response, 200, {
          authorizationUrl: deps.drive.authorizationUrl(scope.provider, {
            state,
            codeVerifier,
            redirectUri: redirectUri(scope.provider),
          }),
          expiresAt: new Date(expiresAt).toISOString(),
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CONNECT_CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };

  const callback: Route = {
    contract: CALLBACK_CONTRACT,
    async handle(request, response, params) {
      // The code and state are in this request's URL: no referrer may carry them on.
      const back = (path: string, result: "connected" | "failed") => {
        const target = new URL(localReturnPath(path) ?? "/", LOCAL);
        target.searchParams.set("cloudImport", result);
        response.writeHead(303, {
          location: `${target.pathname}${target.search}`,
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
          "content-length": "0",
        });
        response.end();
      };
      try {
        const provider = providerOf(params?.provider);
        const query = singleQuery(request);
        const state = query?.state;
        const pending =
          state === undefined || state.length > 512
            ? undefined
            : deps.store.takeConnect(state, now());
        if (provider === null || query === null || state === undefined || pending === undefined)
          return back("/", "failed");
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        const live = token !== undefined && (await deps.actors.currentActor(token)).userId !== null;
        const allowed = live && (await institutionAllows(token, provider));
        const code = query.code;
        if (
          pending.provider !== provider ||
          token === undefined ||
          !live ||
          sessionKeyOf(token) !== pending.sessionKey ||
          query.error !== undefined ||
          code === undefined ||
          code.length === 0 ||
          code.length > 4096 ||
          !enabled(provider) ||
          !allowed
        ) {
          return back(pending.returnPath, "failed");
        }
        const exchanged = await deps.drive.exchangeCode(provider, {
          code,
          codeVerifier: pending.codeVerifier,
          redirectUri: redirectUri(provider),
        });
        if (!exchanged.ok) return back(pending.returnPath, "failed");
        const at = now();
        // A disconnect while the code was exchanged cancelled this consent:
        // the fresh token is not kept, and Google is asked to forget it.
        const kept = deps.store.finishConnect(
          state,
          exchanged.accessToken,
          at + exchanged.expiresInSeconds * 1000 - TOKEN_SKEW_MS,
          at,
        );
        if (!kept) {
          await deps.drive.revoke(provider, exchanged.accessToken);
          return back(pending.returnPath, "failed");
        }
        return back(pending.returnPath, "connected");
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CALLBACK_CONTRACT.id);
        const spec = CALLBACK_CONTRACT.errors.find((entry) => entry.status === 503);
        return sendHtmlProblem(response, spec!, CALLBACK_PAGE);
      }
    },
  };

  const versions: Route = {
    contract: VERSIONS_CONTRACT,
    async handle(request, response, params) {
      const scope = workScope(request, response, params);
      if (scope === undefined) return;
      const query = singleQuery(request);
      if (query === null || !Value.Check(VERSIONS_CONTRACT.request.query!, { ...query })) {
        return sendProblem(response, 422, "invalid_input");
      }
      const fileRef = query.fileRef ?? "";
      try {
        if (!(await gate(response, scope.token, scope.documentId))) return;
        if (!enabled(scope.provider) || !(await institutionAllows(scope.token, scope.provider)))
          return sendProblem(response, 503, "cloud_import_disabled");
        const sessionKey = sessionKeyOf(scope.token);
        const accessToken = deps.store.token(sessionKey, scope.provider, now());
        if (accessToken === undefined) return sendProblem(response, 409, "cloud_not_connected");
        const listed = await deps.drive.listVersions(scope.provider, accessToken, fileRef);
        if (!listed.ok) return answerRefusal(response, listed.reason, sessionKey, scope.provider);
        return sendJson(response, 200, {
          provider: scope.provider,
          fileRef,
          versions: listed.value,
          complete: false,
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), VERSIONS_CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };

  const read: Route = {
    contract: READ_CONTRACT,
    async handle(request, response, params) {
      const scope = workScope(request, response, params);
      if (scope === undefined) return;
      const body = (await jsonBody(request, response, READ_CONTRACT)) as
        { fileRef: string; versionId: string; requestKey?: string } | undefined;
      if (body === undefined) return;
      try {
        if (!(await gate(response, scope.token, scope.documentId))) return;
        if (!enabled(scope.provider) || !(await institutionAllows(scope.token, scope.provider)))
          return sendProblem(response, 503, "cloud_import_disabled");
        const sessionKey = sessionKeyOf(scope.token);
        const accessToken = deps.store.token(sessionKey, scope.provider, now());
        if (accessToken === undefined) return sendProblem(response, 409, "cloud_not_connected");
        const version = await deps.drive.readVersion(
          scope.provider,
          accessToken,
          body.fileRef,
          body.versionId,
          MAX_IMPORT_RAW_BYTES,
        );
        if (!version.ok) {
          if (version.reason === "invalid") return sendProblem(response, 422, "invalid_document");
          return answerRefusal(response, version.reason, sessionKey, scope.provider);
        }
        // ARH-S9b: under a request key the import and its nodes get ids read from the key, so the
        // same version read again gives the manifest the first request stored.
        const ids =
          body.requestKey === undefined
            ? undefined
            : requestIds(
                [READ_CONTRACT.id, scope.documentId, scope.provider],
                body.requestKey.toLowerCase(),
              );
        const prepared = prepareDocxImport({
          ...(ids === undefined ? {} : { importId: ids.id, uuid: seededUuid(ids.idSeed) }),
          bytes: version.value.bytes,
          documentId: scope.documentId,
          fileName: null,
          limits: IMPORT_READ_LIMITS,
          cloudVersion: { savedAt: version.value.savedAt },
        });
        if (!prepared.ok) {
          if (prepared.code === "FILE_TOO_LARGE")
            return sendProblem(response, 413, "body_too_large");
          if (prepared.code === "MANIFEST_INVALID")
            return sendProblem(response, 422, "invalid_input");
          return sendProblem(response, 422, "invalid_document");
        }
        const { preview } = prepared;
        const stored = await deps.imports.prepare(scope.token, {
          documentId: scope.documentId,
          importId: preview.importId,
          manifest: preview.manifestText,
          manifestSha256: preview.manifestSha256,
          fileName: null,
          once: ids !== undefined,
        });
        if (stored.status === "not_allowed")
          return sendProblem(response, 403, "import_not_allowed");
        if (stored.status !== "prepared") return refusalOf(response, stored.status);
        return sendJson(response, 201, {
          importId: preview.importId,
          manifestSha256: preview.manifestSha256,
          source: "import",
          evidenceKind: "imported",
          importKind: "cloud-version",
          fileFormat: "docx",
          content: preview.content,
          traces: preview.manifest.fileFormat === "docx" ? preview.manifest.traces : [],
          rawByteLength: preview.rawByteLength,
          fileName: null,
          savedAt: version.value.savedAt,
          baseRevision: stored.baseRevision,
          expiresAt: new Date(
            Date.parse(stored.preparedAt) + IMPORT_PENDING_LIFETIME_MS,
          ).toISOString(),
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), READ_CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };

  const disconnect: Route = {
    contract: DISCONNECT_CONTRACT,
    async handle(request, response, params) {
      const provider = providerOf(params?.provider);
      if (provider === null) return refuse(response, 404, "not_found");
      const token = await liveToken(request, response, DISCONNECT_CONTRACT.id);
      if (token === undefined) return;
      try {
        // Also cancels the consents this session started and not yet finished.
        const accessToken = deps.store.disconnect(sessionKeyOf(token), provider);
        if (accessToken !== undefined && deps.drive.enabled(provider)) {
          await deps.drive.revoke(provider, accessToken);
        }
        response.writeHead(204, { "cache-control": "no-store" });
        response.end();
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), DISCONNECT_CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };

  /**
   * Asks the provider to revoke a token this route took; never fails the answer. The report
   * carries a fixed message only: a provider's error could name the token.
   */
  const revokeQuietly = async (
    provider: CloudImportProvider,
    accessToken: string,
    requestId: string,
  ): Promise<void> => {
    try {
      await deps.drive.revoke(provider, accessToken);
    } catch {
      reportServerError(
        "route",
        new Error("cloud token not revoked"),
        requestId,
        MILESTONE_IMPORT_CONTRACT.id,
      );
    }
  };

  const importMilestoneVersions: Route = {
    contract: MILESTONE_IMPORT_CONTRACT,
    async handle(request, response, params) {
      const scope = workScope(request, response, params);
      if (scope === undefined) return;
      const milestoneId = params?.milestoneId ?? "";
      if (!MILESTONE_ID.test(milestoneId)) return refuse(response, 404, "not_found");
      const body = (await jsonBody(request, response, MILESTONE_IMPORT_CONTRACT)) as
        { fileRef: string; versionIds: string[]; requestKey?: string } | undefined;
      if (body === undefined) return;
      if (new Set(body.versionIds).size !== body.versionIds.length) {
        return refuse(response, 422, "invalid_input");
      }
      const milestones = deps.milestones;
      if (milestones === undefined) return sendProblem(response, 503, "unavailable");
      const { provider } = scope;
      const lowerMilestoneId = milestoneId.toLowerCase();
      // ARH-S9b: under a request key every version gets ids read from the key and its position.
      const requestKey = body.requestKey?.toLowerCase();
      const idsAt = (position: number) =>
        requestKey === undefined
          ? undefined
          : requestIds(
              [MILESTONE_IMPORT_CONTRACT.id, scope.documentId, lowerMilestoneId, String(position)],
              requestKey,
            );
      // The digest alone goes to the database: the ids of a provider are not kept (C-14).
      const requestDigest = sha256Hex(JSON.stringify([provider, body.fileRef, body.versionIds]));
      let accessToken: string | undefined;
      try {
        // Only the student owner passes the gate's scope, so another's work costs no call
        // to the provider. As for an uploaded version (PROC-KT-SRV), whether the assignment
        // allows an import into the editor does not decide; the database does at prepare.
        const gate = await deps.imports.gate(scope.token, scope.documentId);
        if (gate.status !== "allowed" && gate.status !== "not_allowed") {
          return refusalOf(response, gate.status);
        }
        if (!enabled(provider) || !(await institutionAllows(scope.token, provider)))
          return sendProblem(response, 503, "cloud_import_disabled");
        // A repeat is answered from the first outcome before the token is taken: the first request
        // spent its consent, so a repeat has none and reads nothing from the provider.
        if (requestKey !== undefined) {
          const replay = await milestones.replay(scope.token, {
            documentId: scope.documentId,
            milestoneId: lowerMilestoneId,
            requestKey,
            requestDigest,
            versionIds: body.versionIds.map((_, position) => idsAt(position)!.id),
          });
          if (replay.status === "replayed") {
            return sendJson(response, 201, {
              versions: replay.versions.map((version) =>
                preparedVersion(version, lowerMilestoneId, JSON.parse(version.content)),
              ),
            });
          }
          if (replay.status !== "none") return refusalOf(response, replay.status);
        }
        const sessionKey = sessionKeyOf(scope.token);
        accessToken = deps.store.token(sessionKey, provider, now());
        if (accessToken === undefined) return sendProblem(response, 409, "cloud_not_connected");
        // One import per consent (C-14): the token is forgotten now and revoked at the end.
        deps.store.dropToken(sessionKey, provider);
        const kept: CloudMilestoneVersionInput[] = [];
        const contents: unknown[] = [];
        for (const [position, versionId] of body.versionIds.entries()) {
          const version = await deps.drive.readVersion(
            provider,
            accessToken,
            body.fileRef,
            versionId,
            MAX_IMPORT_RAW_BYTES,
          );
          if (!version.ok) {
            if (version.reason === "invalid") return sendProblem(response, 422, "invalid_document");
            return answerRefusal(response, version.reason, sessionKey, provider);
          }
          const ids = idsAt(position);
          const read = readVersion(version.value.bytes, ids && seededUuid(ids.idSeed));
          if (!read.ok) {
            return read.tooLarge
              ? sendProblem(response, 413, "body_too_large")
              : sendProblem(response, 422, "invalid_document");
          }
          kept.push({
            versionId: ids?.id ?? randomUUID(),
            fileFormat: read.format,
            rawByteLength: version.value.bytes.length,
            content: read.canonical,
            contentSha256: sha256Hex(read.canonical),
            providerSavedAt: version.value.savedAt,
          });
          contents.push(read.content);
        }
        const next = idsAt(kept.length);
        const stored = await milestones.prepareAll(scope.token, {
          documentId: scope.documentId,
          milestoneId: lowerMilestoneId,
          provider,
          versions: kept,
          ...(next === undefined || requestKey === undefined
            ? {}
            : { once: { nextVersionId: next.id, requestKey, requestDigest } }),
        });
        if (stored.status === "not_allowed")
          return sendProblem(response, 403, "import_not_allowed");
        if (stored.status !== "prepared") return refusalOf(response, stored.status);
        if (stored.preparedAt.length !== kept.length) {
          throw new Error("prepared versions do not match the versions read");
        }
        return sendJson(response, 201, {
          versions: kept.map((version, index) =>
            preparedVersion(
              { ...version, provider, preparedAt: stored.preparedAt[index]! },
              lowerMilestoneId,
              contents[index],
            ),
          ),
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), MILESTONE_IMPORT_CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      } finally {
        if (accessToken !== undefined) {
          await revokeQuietly(provider, accessToken, requestIdOf(response));
        }
      }
    },
  };

  const cloudSource: Route = {
    contract: CLOUD_SOURCE_CONTRACT,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const documentId = workIdFromPath(params?.documentId ?? "");
      const versionId = params?.versionId ?? "";
      if (documentId === null || !isWorkId(documentId) || !UUID_V4.test(versionId)) {
        return refuse(response, 404, "not_found");
      }
      const milestones = deps.milestones;
      if (milestones === undefined) return sendProblem(response, 503, "unavailable");
      try {
        const answer = await milestones.read(token, documentId, versionId);
        if (answer.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (answer.status === "unavailable") return sendProblem(response, 503, "unavailable");
        if (answer.status !== "read" || answer.source === null) {
          return sendProblem(response, 404, "not_found");
        }
        return sendJson(response, 200, {
          versionId,
          source: "import",
          provider: answer.source.provider,
          providerSavedAt: answer.source.providerSavedAt,
        });
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CLOUD_SOURCE_CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };

  return [
    providers,
    connect,
    callback,
    versions,
    read,
    disconnect,
    importMilestoneVersions,
    cloudSource,
  ];
}

/**
 * The eight routes over main's withActor, the environment's OAuth clients and
 * the given fetch; one store per process. Without APP_ORIGIN or a client, the
 * provider is off.
 */
export function createCloudImportRoutesFor(
  main: { withActor: WithActor },
  env: Readonly<Record<string, string | undefined>>,
  options: {
    readonly fetch: CloudDriveFetch;
    readonly appOrigin: string | null;
    /** The institutions' switches; read from config/faculties when not given (tests give theirs). */
    readonly sources?: InstitutionImportSources;
    /** SRV-GDOCS: the process's one store, shared with the gdocs routes; a fresh one when not given. */
    readonly store?: CloudSessionStore;
  },
): Route[] {
  return createCloudImportRoutes({
    imports: createImports(main.withActor),
    milestones: createMilestoneCloudSources(main.withActor),
    actors: createActorReader(main.withActor),
    sources: options.sources ?? readInstitutionImportSources(resolve("config/faculties")),
    drive: createCloudDrive(cloudDriveConfigOf(env), options.fetch),
    store: options.store ?? createCloudSessionStore(),
    appOrigin: options.appOrigin,
  });
}
