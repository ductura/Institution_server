// LM-POPRAVI-SRV: the HTTP edge of app-admin.lekta-editor-repair.get,
// app-admin.lekta-editor-repair.put and lekta.editor-repair.get, the per-faculty setting "Lekta's
// repair in the editor". The caller comes from the session; who may is the database's. Only the
// application administrator reads every faculty and changes one, anyone else 403; any signed-in
// account reads its own faculty's setting. A body or slug outside the contract is 422 before the
// database, a slug of no faculty 422 from it. A read from another site is 403. A throw is 503
// and is reported.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  appAdminLektaEditorRepairGet,
  appAdminLektaEditorRepairPut,
  lektaEditorRepairGet,
  type LektaEditorRepairInput,
} from "../../contracts/index.ts";
import { createLektaEditorRepair, type WithActor } from "../../database/index.ts";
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

const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const BODY_TIMEOUT_MS = 5_000;
const SLUG = /^[a-z0-9-]{2,32}$/u;

function unavailable(response: ServerResponse, route: string, error: unknown): void {
  reportServerError("route", error, requestIdOf(response), route);
  sendProblem(response, 503, "unavailable");
}

/** A read from another site is refused; a browser on the same site, or no browser, passes. */
function crossSite(request: IncomingMessage): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return site !== undefined && (site.length !== 1 || site[0] !== "same-origin");
}

type Body = { ok: true; input: LektaEditorRepairInput } | { ok: false };

/** The JSON body of a change, checked against the contract; refused if not. */
async function inputOf(request: IncomingMessage, response: ServerResponse): Promise<Body> {
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
    refuse(response, 415, "unsupported_media_type");
    return { ok: false };
  }
  const raw = await readBodyWithLimit(
    request,
    appAdminLektaEditorRepairPut.request.maxBodyBytes ?? 0,
    BODY_TIMEOUT_MS,
  );
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return { ok: false };
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return { ok: false };
  }
  if (!Value.Check(appAdminLektaEditorRepairPut.request.body!, json.value)) {
    sendProblem(response, 422, "invalid_input");
    return { ok: false };
  }
  return { ok: true, input: json.value as LektaEditorRepairInput };
}

export function createLektaEditorRepairRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  const repair = createLektaEditorRepair(withActor);
  return [
    {
      contract: appAdminLektaEditorRepairGet,
      async handle(request, response) {
        if (crossSite(request)) return sendProblem(response, 403, "forbidden");
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        try {
          const result = await repair.list(token);
          if (result.status === "unauthorized") return sendProblem(response, 401, "unauthorized");
          if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
          sendJson(response, 200, { faculties: result.faculties });
        } catch (error) {
          unavailable(response, appAdminLektaEditorRepairGet.id, error);
        }
      },
    },
    {
      contract: appAdminLektaEditorRepairPut,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const slug = params?.slug ?? "";
        const body = await inputOf(request, response);
        if (!body.ok) return;
        if (!SLUG.test(slug)) return sendProblem(response, 422, "invalid_input");
        try {
          const result = await repair.set(token, slug, body.input.enabled);
          if (result.status === "unauthorized") return sendProblem(response, 401, "unauthorized");
          if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
          if (result.status === "invalid_input") return sendProblem(response, 422, "invalid_input");
          response.writeHead(204, { "cache-control": "no-store" });
          response.end();
        } catch (error) {
          return unavailable(response, appAdminLektaEditorRepairPut.id, error);
        }
        void recordActivity(token, withActor).catch(() => undefined);
      },
    },
    {
      contract: lektaEditorRepairGet,
      async handle(request, response) {
        if (crossSite(request)) return sendProblem(response, 403, "forbidden");
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        try {
          const result = await repair.mine(token);
          if (result.status === "unauthorized") return sendProblem(response, 401, "unauthorized");
          sendJson(response, 200, { enabled: result.enabled, changedAt: result.changedAt });
        } catch (error) {
          unavailable(response, lektaEditorRepairGet.id, error);
        }
      },
    },
  ];
}
