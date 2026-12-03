// SRV-USTANOVA-ZNAK (Ductus#2063): the HTTP edge of the display mark of an
// institution over server/database/institution-branding.
//
//   GET /api/v1/institution/branding              institution.branding.get
//   GET /api/v1/institution/branding/logo/{hash}  institution.branding-logo.get
//   PUT /api/v1/institution/branding              institution.branding.put
//
// Who may and which institution are the database's (migration
// 20261221460000); the caller comes only from the session. Without a row the
// GET answers 200 with every field null, and WEB shows the neutral mark. The
// logo is served under its SHA-256 only, with its own type, nosniff and an
// immutable cache; any other hash is 404. The PUT body is checked against its
// contract, the session asked whether it may write, and only then the logo read
// as a whole PNG or WebP (server/institution); the write itself checks again. An accepted write hands one
// institution.branding_updated record to the log, without waiting for it.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  institutionBrandingGet,
  institutionBrandingLogoGet,
  institutionBrandingPut,
  type InstitutionBranding,
} from "../../contracts/index.ts";
import {
  createInstitutionBrandingStore,
  type InstitutionBrandingStore,
  type StoredBranding,
  type WithActor,
} from "../../database/index.ts";
import { parseBrandingBody } from "../../institution/index.ts";
import type { LogWriter } from "../../log/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";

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

const BODY_TIMEOUT_MS = 10_000;
const LOGO_PATH = "/api/v1/institution/branding/logo/";
const IMMUTABLE = "private, max-age=31536000, immutable";
const HASH = /^[0-9a-f]{64}$/u;

const EMPTY: InstitutionBranding = {
  shortLabel: null,
  universityNameHr: null,
  universityNameEn: null,
  logo: null,
  sourceUrl: null,
  permissionNote: null,
  updatedAt: null,
};

/** The wire shape of a stored row; null is the empty mark. */
export function brandingAnswer(stored: StoredBranding | null): InstitutionBranding {
  if (stored === null) return EMPTY;
  return {
    shortLabel: stored.shortLabel,
    universityNameHr: stored.universityNameHr,
    universityNameEn: stored.universityNameEn,
    logo:
      stored.logo === null
        ? null
        : {
            url: `${LOGO_PATH}${stored.logo.sha256}`,
            mediaType: stored.logo.mediaType,
            width: stored.logo.width,
            height: stored.logo.height,
            sha256: stored.logo.sha256,
            bytes: stored.logo.bytes,
          },
    sourceUrl: stored.sourceUrl,
    permissionNote: stored.permissionNote,
    updatedAt: stored.updatedAt,
  };
}

const GET_BODY = institutionBrandingGet.responses[0].body;
const PUT_BODY = institutionBrandingPut.responses[0].body;
const PUT_INPUT = institutionBrandingPut.request.body;

function hasQuery(url: string | undefined): boolean {
  const target = url ?? "";
  const at = target.indexOf("?");
  return at >= 0 && new URLSearchParams(target.slice(at + 1)).size > 0;
}

function unavailable(response: ServerResponse, id: string, error: unknown): void {
  reportServerError("route", error, requestIdOf(response), id);
  sendProblem(response, 503, "unavailable");
}

export type InstitutionBrandingRoutesOptions = {
  readonly store: InstitutionBrandingStore;
  /** Session activity for an accepted write (session/recordActivity). */
  readonly recordActivity?: (token: string) => Promise<unknown>;
  /** The log service; without it no record is written. */
  readonly log?: LogWriter;
  /** The clock of the record; a fake one in tests. */
  readonly now?: () => Date;
};

export function createInstitutionBrandingRoutes({
  store,
  recordActivity: touch,
  log,
  now = () => new Date(),
}: InstitutionBrandingRoutesOptions): Route[] {
  const read: Route = {
    contract: institutionBrandingGet,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      if (hasQuery(request.url)) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await store.read(token);
        if (result.status === "unauthorized") return sendProblem(response, 401, "unauthorized");
        const answer = brandingAnswer(result.branding);
        if (Value.Check(GET_BODY, answer)) return sendJson(response, 200, answer);
        unavailable(response, institutionBrandingGet.id, new Error("answer outside the contract"));
      } catch (error) {
        unavailable(response, institutionBrandingGet.id, error);
      }
    },
  };

  const logo: Route = {
    contract: institutionBrandingLogoGet,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const hash = typeof params?.hash === "string" ? params.hash : "";
      try {
        const result = await store.logo(token, HASH.test(hash) ? hash : "");
        if (result.status !== "ok") {
          return result.status === "unauthorized"
            ? sendProblem(response, 401, "unauthorized")
            : sendProblem(response, 404, "not_found");
        }
        response.writeHead(200, {
          "content-type": result.mediaType,
          "content-length": String(result.bytes.length),
          "cache-control": IMMUTABLE,
          etag: `"${hash}"`,
          "x-content-type-options": "nosniff",
        });
        response.end(result.bytes);
      } catch (error) {
        unavailable(response, institutionBrandingLogoGet.id, error);
      }
    },
  };

  const write: Route = {
    contract: institutionBrandingPut,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const types = request.headersDistinct["content-type"];
      if (
        types?.length !== 1 ||
        types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
      ) {
        return refuse(response, 415, "unsupported_media_type");
      }
      const raw = await readBodyWithLimit(
        request,
        institutionBrandingPut.request.maxBodyBytes,
        BODY_TIMEOUT_MS,
      );
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(PUT_INPUT, json.value)) return sendProblem(response, 422, "invalid_input");
      try {
        // Who may write is asked before the logo is read: reading a PNG costs
        // CPU, which only a session that may write gets to spend.
        const writer = await store.writer(token);
        if (writer.status === "unauthorized") return sendProblem(response, 401, "unauthorized");
        if (writer.status === "forbidden") return sendProblem(response, 403, "forbidden");
        const body = parseBrandingBody(json.value);
        if (body === undefined) return sendProblem(response, 422, "invalid_input");
        const outcome = await store.put(token, body);
        switch (outcome.status) {
          case "unauthorized":
            return sendProblem(response, 401, "unauthorized");
          case "forbidden":
            return sendProblem(response, 403, "forbidden");
          case "invalid_input":
            return sendProblem(response, 422, "invalid_input");
        }
        const answer = brandingAnswer(outcome.branding);
        if (!Value.Check(PUT_BODY, answer)) {
          return unavailable(
            response,
            institutionBrandingPut.id,
            new Error("answer outside the contract"),
          );
        }
        sendJson(response, 200, answer);
        if (touch !== undefined) void touch(token).catch(() => undefined);
        if (log !== undefined) {
          const record = {
            time: now().toISOString(),
            event: "institution.branding_updated",
            requestId: requestIdOf(response),
            accountKind: "institution_admin",
            fields: { hasLogo: answer.logo !== null },
          };
          void Promise.resolve()
            .then(() => log(record))
            .catch(() => undefined);
        }
      } catch (error) {
        unavailable(response, institutionBrandingPut.id, error);
      }
    },
  };

  return [read, logo, write];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createInstitutionBrandingRoutesFor(
  main: { withActor: WithActor },
  log?: LogWriter,
): Route[] {
  return createInstitutionBrandingRoutes({
    store: createInstitutionBrandingStore(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
    ...(log === undefined ? {} : { log }),
  });
}
