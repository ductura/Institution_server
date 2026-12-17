// SRV-PUSH (contract server/contracts/routes/push.ts): the HTTP edge of Web Push. Only the edge:
// the session, the JSON body against the contract, the subscription check of server/domain/push
// (re-exported by server/database: an https URL of a known push service, a P-256 point and a
// 16-byte secret), then the port. The feature is on only while the switch PUSH_ENABLED is true
// and the VAPID keys are configured (PUSH_VAPID_PUBLIC_KEY, PUSH_VAPID_PRIVATE_KEY,
// PUSH_VAPID_SUBJECT; owner secrets, never in the repo). While off, push.status.get says so and a
// subscription is 503 push_disabled; withdrawing one and the switches still work. The private key
// never reaches the browser, a log or an error: only the public key is answered.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  pushPreferencesGet,
  pushPreferencesPut,
  pushStatusGet,
  pushSubscriptionDelete,
  pushSubscriptionPut,
} from "../../contracts/index.ts";
import {
  createPushStore,
  parsePushSubscription,
  parseVapidKeys,
  PUSH_ENABLED,
  type PushPreferences,
  type PushStore,
  type VapidKeys,
} from "../../database/index.ts";
import { checkSession, liveSessionTokenFromCookie } from "../../session/index.ts";
import {
  type Databases,
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  type Route,
  sendJson,
  sendProblem,
} from "../index.ts";

export {
  createPushDeliver,
  createPushSend,
  PUSH_SEND_TIMEOUT_MS,
  PUSH_TTL_SECONDS,
  type PushDeliverDeps,
  type PushSend,
} from "./deliver.ts";

type Env = Readonly<Record<string, string | undefined>>;
type Contract = Route["contract"];
type Actors = Databases["main"]["actorReader"];
type Outcome = { readonly status: string; readonly body?: unknown };

export const PUSH_VAPID_PUBLIC_KEY_VARIABLE = "PUSH_VAPID_PUBLIC_KEY";
export const PUSH_VAPID_PRIVATE_KEY_VARIABLE = "PUSH_VAPID_PRIVATE_KEY";
export const PUSH_VAPID_SUBJECT_VARIABLE = "PUSH_VAPID_SUBJECT";

const BODY_TIMEOUT_MS = 15_000;
const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const REFUSALS = new Map<string, number>([
  ["unauthorized", 401],
  ["invalid_input", 422],
]);

/** Whether push is on, and the keys when it is. */
export type PushConfig =
  | { readonly enabled: true; readonly keys: VapidKeys }
  | { readonly enabled: false; readonly problems: readonly string[] };

/**
 * The push configuration of the environment: on only with the switch on and all three VAPID
 * variables good. The problems name a variable, never its value. With the switch off the
 * variables are not read at all.
 */
export function pushConfigOf(env: Env, switchOn: boolean = PUSH_ENABLED): PushConfig {
  if (!switchOn) return { enabled: false, problems: [] };
  const parsed = parseVapidKeys({
    publicKey: env[PUSH_VAPID_PUBLIC_KEY_VARIABLE],
    privateKey: env[PUSH_VAPID_PRIVATE_KEY_VARIABLE],
    subject: env[PUSH_VAPID_SUBJECT_VARIABLE],
  });
  return parsed.ok
    ? { enabled: true, keys: parsed.keys }
    : { enabled: false, problems: parsed.problems };
}

function answer(response: ServerResponse, result: Outcome): void {
  if (result.status === "ok") {
    if (result.body === undefined) {
      response.writeHead(204, { "cache-control": "no-store" });
      response.end();
      return;
    }
    return sendJson(response, 200, result.body);
  }
  sendProblem(response, REFUSALS.get(result.status) ?? 500, result.status);
}

/** A live session (an old or a logged-out cookie is 401), then `run`. */
async function withSession(
  request: IncomingMessage,
  response: ServerResponse,
  actors: Actors,
  run: (token: string) => Promise<void>,
): Promise<void> {
  const session = await checkSession(liveSessionTokenFromCookie(request.headers.cookie), actors, {
    live: true,
  });
  if (!session.ok) {
    return session.refusal === "unauthenticated"
      ? refuse(response, 401, "unauthorized")
      : refuse(response, 503, "unavailable");
  }
  await run(session.token);
}

/** The JSON body checked against the contract, or the refusal already sent. */
async function bodyOf(
  request: IncomingMessage,
  response: ServerResponse,
  contract: Contract,
): Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false }> {
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
    refuse(response, 415, "unsupported_media_type");
    return { ok: false };
  }
  const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes!, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return { ok: false };
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return { ok: false };
  }
  if (!Value.Check(contract.request.body!, json.value)) {
    sendProblem(response, 422, "invalid_input");
    return { ok: false };
  }
  return { ok: true, value: json.value };
}

function route(
  contract: Contract,
  actors: Actors,
  run: (token: string, request: IncomingMessage, response: ServerResponse) => Promise<void>,
): Route {
  return {
    contract,
    handle: (request, response) =>
      withSession(request, response, actors, async (token) => {
        try {
          await run(token, request, response);
        } catch (error) {
          reportServerError("route", error, requestIdOf(response), contract.id);
          if (!response.headersSent) sendProblem(response, 503, "unavailable");
        }
      }),
  };
}

export function createPushRoutes(store: PushStore, actors: Actors, config: PushConfig): Route[] {
  return [
    route(pushStatusGet, actors, async (_token, _request, response) => {
      response.setHeader("cache-control", "no-store");
      sendJson(response, 200, {
        enabled: config.enabled,
        applicationServerKey: config.enabled ? config.keys.publicKey : null,
      });
    }),
    route(pushSubscriptionPut, actors, async (token, request, response) => {
      if (!config.enabled) return sendProblem(response, 503, "push_disabled");
      const body = await bodyOf(request, response, pushSubscriptionPut);
      if (!body.ok) return;
      const parsed = parsePushSubscription(body.value);
      if (!parsed.ok) return sendProblem(response, 422, "invalid_input");
      answer(response, await store.subscribe(token, parsed.subscription));
    }),
    route(pushSubscriptionDelete, actors, async (token, request, response) => {
      const body = await bodyOf(request, response, pushSubscriptionDelete);
      if (!body.ok) return;
      const { endpoint } = body.value as { endpoint: string };
      answer(response, await store.unsubscribe(token, endpoint));
    }),
    route(pushPreferencesGet, actors, async (token, _request, response) => {
      const result = await store.preferences(token);
      answer(
        response,
        result.status === "ok" ? { status: "ok", body: result.preferences } : result,
      );
    }),
    route(pushPreferencesPut, actors, async (token, request, response) => {
      const body = await bodyOf(request, response, pushPreferencesPut);
      if (!body.ok) return;
      const result = await store.setPreferences(token, body.value as PushPreferences);
      answer(
        response,
        result.status === "ok" ? { status: "ok", body: result.preferences } : result,
      );
    }),
  ];
}

export function createPushRoutesFor(
  main: Pick<Databases["main"], "withActor" | "actorReader">,
  env: Env,
): Route[] {
  return createPushRoutes(createPushStore(main.withActor), main.actorReader, pushConfigOf(env));
}
