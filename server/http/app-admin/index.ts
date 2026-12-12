// APP-ADMIN-PRIJAVA (Ductus#2071): GET /api/v1/app-admin, the application
// administrator's own check. The database decides who is one (ZD401, ZD403);
// the handler adds the same-origin read, no query, the rights of permissions
// table v2 for the kind app_admin and the contract check of the answer. An
// answer outside the contract, or a throw, is 503 and the throw is reported.
import { Value } from "@sinclair/typebox/value";

import { appAdminGet } from "../../contracts/index.ts";
import { createAppAdminReader, type AppAdminReader, type WithActor } from "../../database/index.ts";
import { ACTIONS, scopeOf } from "../../roles/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

/** The cells of table v2 for app_admin that are not none, in ACTIONS order. */
export function appAdminRights(): { action: string; scope: string }[] {
  const rights: { action: string; scope: string }[] = [];
  for (const action of ACTIONS) {
    const scope = scopeOf("app_admin", action);
    if (scope !== "none") rights.push({ action, scope });
  }
  return rights;
}

/** Only a same-origin read (or none, from a client that sends no header) passes. */
function crossSite(request: Parameters<Route["handle"]>[0]): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return site !== undefined && (site.length !== 1 || site[0] !== "same-origin");
}

function hasQuery(target: string): boolean {
  const queryAt = target.indexOf("?");
  return queryAt >= 0 && new URLSearchParams(target.slice(queryAt + 1)).size > 0;
}

export function createAppAdminRoute(read: AppAdminReader): Route {
  const contract = appAdminGet;
  return {
    contract,
    async handle(request, response) {
      if (crossSite(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      if (hasQuery(request.url ?? "")) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await read(token);
        if (!result.ok) {
          return result.reason === "unauthenticated"
            ? sendProblem(response, 401, "unauthorized")
            : sendProblem(response, 403, "forbidden");
        }
        const body = {
          kind: "app_admin",
          since: result.since.toISOString(),
          rights: appAdminRights(),
        };
        if (Value.Check(contract.responses[0]!.body!, body)) {
          sendJson(response, 200, body);
          return;
        }
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          contract.id,
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

/** The route over main's application withActor; server/server.ts mounts it. */
export function createAppAdminRouteFor({ withActor }: { withActor: WithActor }): Route {
  return createAppAdminRoute(createAppAdminReader(withActor));
}
