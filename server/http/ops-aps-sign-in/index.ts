// ARH-S7c (plan ARHITEKTURA-ULOGA, ductura/.github#232): the operator's
// sign-in to Aplication_server.
//   GET /api/v1/ops/aps-prijava?state=…   ops.aps-sign-in.get
// An operator path: steps 3 and 8 of the pipeline let only a listed operator
// with a confirmed second factor, from an allowed network, reach this handler;
// app.operator_aps_code_issue checks the same again and refuses the app
// administrator. The handler issues a one-time code bound to the state and
// sends the browser to the address of DUCTURA_APS_OPERATOR_LOGIN_URL, never to
// one taken from the request. Aplication_server redeems the code server to
// server (server/http/internal-operator-sign-in.ts).
//
// The session cookie is SameSite=Lax, so the route is reached by a top-level
// navigation from Aplication_server; anything but a navigation is refused.
import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";

import { APS_SIGN_IN_STATE_PATTERN, opsApsSignInGet } from "../../contracts/index.ts";
import {
  actorReader as databaseActorReader,
  operatorApsCodes,
  type ActorReader,
  type OperatorApsCodes,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  markRefused,
  OPERATOR_EXCHANGE_TOKEN_VARIABLE,
  operatorExchangeToken,
  reportServerError,
  requestIdOf,
  type RefusalRedirect,
  sendProblem,
  type Route,
} from "../index.ts";

export const APS_OPERATOR_LOGIN_URL_VARIABLE = "DUCTURA_APS_OPERATOR_LOGIN_URL";
const STATE_RE = new RegExp(APS_SIGN_IN_STATE_PATTERN, "u");
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The redirect target of the environment, or null while the route is off:
 * unset, not an absolute https address (http only on a loopback host), or
 * carrying credentials or a fragment.
 */
export function apsOperatorLoginUrl(env: Readonly<Record<string, string | undefined>>): URL | null {
  const value = env[APS_OPERATOR_LOGIN_URL_VARIABLE]?.trim();
  if (value === undefined || value === "" || !URL.canParse(value)) return null;
  const url = new URL(value);
  const secure =
    url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
  if (!secure || url.username !== "" || url.password !== "" || url.hash !== "") return null;
  if (url.searchParams.has("code") || url.searchParams.has("state")) return null;
  return url;
}

const isNavigation = (request: IncomingMessage): boolean => {
  const mode = request.headersDistinct["sec-fetch-mode"];
  return mode?.length === 1 && mode[0] === "navigate";
};

/**
 * An operator whose browser navigates here without a live session or a recent
 * use of the security key, or whom the database refuses, is sent back to the
 * configured address with `error` and no code, so that the page there says what
 * to do next. It is a refusal like the bare one: it carries the request id,
 * closes the connection and does not extend the session. The
 * target is the environment's alone; nothing of the request is echoed. Any
 * other request and path, and an unconfigured server, keep the bare refusal.
 */
export function apsSignInRefusalRedirect(
  env: Readonly<Record<string, string | undefined>>,
): RefusalRedirect {
  const target = apsOperatorLoginUrl(env);
  return (request, response, reason) => {
    const path = (request.url ?? "").split("?", 1)[0];
    if (target === null || request.method !== "GET" || path !== opsApsSignInGet.path) return false;
    if (!isNavigation(request) || response.headersSent) return false;
    const location = new URL(target);
    location.searchParams.set("error", reason);
    markRefused(response);
    requestIdOf(response);
    response.writeHead(303, {
      connection: "close",
      location: location.href,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "content-length": "0",
    });
    response.end();
    return true;
  };
}

/**
 * One line for the start when either variable of the sign-in is set but
 * refused, so its route stays 404: only the names, never a value. Null when
 * both are accepted or unset; unset is a supported setup.
 */
export function apsSignInRefusedLine(
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  const set = (name: string): boolean => (env[name] ?? "").trim() !== "";
  const variables = [
    ...(set(APS_OPERATOR_LOGIN_URL_VARIABLE) && apsOperatorLoginUrl(env) === null
      ? [APS_OPERATOR_LOGIN_URL_VARIABLE]
      : []),
    ...(set(OPERATOR_EXCHANGE_TOKEN_VARIABLE) && operatorExchangeToken(env) === null
      ? [OPERATOR_EXCHANGE_TOKEN_VARIABLE]
      : []),
  ];
  return variables.length === 0
    ? null
    : JSON.stringify({ event: "server.aps_sign_in_refused", variables });
}

/** The state of a query that holds it exactly once and nothing else, else null. */
function stateOf(rawUrl: string | undefined): string | null {
  const query = (rawUrl ?? "").split("?").slice(1).join("?");
  const params = new URLSearchParams(query);
  const keys = [...params.keys()];
  const state = params.get("state");
  return keys.length === 1 && keys[0] === "state" && state !== null && STATE_RE.test(state)
    ? state
    : null;
}

const sha256 = (text: string): Buffer => createHash("sha256").update(text, "utf8").digest();

export type OpsApsSignInOptions = {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** For tests: a port of their own. Default: the application database. */
  readonly codes?: Pick<OperatorApsCodes, "issue">;
  /** For tests: a reader of their own. Default: the application database. */
  readonly actorReader?: Pick<ActorReader, "currentActor">;
};

export function createOpsApsSignInRoute(options: OpsApsSignInOptions): Route {
  const target = apsOperatorLoginUrl(options.env);
  const codes = options.codes ?? operatorApsCodes;
  const actors = options.actorReader ?? databaseActorReader;
  const redirect = apsSignInRefusalRedirect(options.env);
  return {
    contract: opsApsSignInGet,
    refusalRedirect: redirect,
    async handle(request, response) {
      // The session comes before the configuration: without a live one the
      // answer is 401, never 404. A navigation is redirected instead where an
      // address is configured, so there the two cases do differ.
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) {
        if (redirect(request, response, "login_required")) return;
        return sendProblem(response, 401, "unauthenticated");
      }
      if (target === null) {
        try {
          const { userId } = await actors.currentActor(token);
          if (userId === null) return sendProblem(response, 401, "unauthenticated");
        } catch (error) {
          reportServerError("route", error, requestIdOf(response), opsApsSignInGet.id);
          return sendProblem(response, 503, "unavailable");
        }
        return sendProblem(response, 404, "not_found");
      }
      const mode = request.headersDistinct["sec-fetch-mode"];
      if (mode !== undefined && (mode.length !== 1 || mode[0] !== "navigate")) {
        return sendProblem(response, 403, "forbidden");
      }
      const state = stateOf(request.url);
      if (state === null) return sendProblem(response, 422, "invalid_input");
      const code = randomBytes(32).toString("base64url");
      try {
        const issued = await codes.issue(token, sha256(code), sha256(state));
        switch (issued.status) {
          case "unauthenticated":
            if (redirect(request, response, "login_required")) return;
            return sendProblem(response, 401, "unauthenticated");
          // The database refuses without a reason: usually an operator who is an
          // application administrator too, whom a new confirmation cannot help.
          case "forbidden":
            if (redirect(request, response, "access_denied")) return;
            return sendProblem(response, 403, "forbidden");
          case "invalid":
            return sendProblem(response, 422, "invalid_input");
          case "issued":
            break;
        }
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), opsApsSignInGet.id);
        return sendProblem(response, 503, "unavailable");
      }
      const location = new URL(target);
      location.searchParams.set("code", code);
      location.searchParams.set("state", state);
      response.writeHead(303, {
        location: location.href,
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "content-length": "0",
      });
      response.end();
    },
  };
}
