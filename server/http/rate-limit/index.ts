import type { ServerResponse } from "node:http";

import { TOO_MANY_REQUESTS } from "../../contracts/index.ts";
import { type ActorReader, sessionPrincipal, sessionTokenFromCookie } from "../../session/index.ts";
import { classOf, createRateLimiter, type RateLimits } from "../../traffic/index.ts";
import { createRateLimitLog, refuse, type Route } from "../index.ts";
import { needsIdleCheck } from "../security/index.ts";

import {
  accountSubmissionLimit,
  createInstitutionPolicy,
  type EgressPolicy,
  type InstitutionPolicy,
  type PolicyRefusal,
} from "./institution-policy.ts";

export { readRateLimitConfig } from "./config.ts";
export {
  createInstitutionPolicy,
  EGRESS_POLICY_VARIABLE,
  type EgressPolicy,
  type InstitutionPolicy,
  NO_EGRESS_POLICY,
  noteLoginAttempt,
  parseEgressPolicy,
} from "./institution-policy.ts";

const WINDOW_MS = 60_000;
const MAX_WINDOWS = 50_000;

/** The existing early IP check, with account limits enforced on matched routes. */
export function createAddressRateLimiter(limits: RateLimits, now = Date.now) {
  return createRateLimiter({ limits, now, sessionTokenOf: () => undefined });
}

/** The early check with the institution egress policy (SRV-NAT-POLITIKA) around the base one. */
export function createEgressRateLimiter(
  limits: RateLimits,
  egress: EgressPolicy,
  now = Date.now,
): InstitutionPolicy {
  return createInstitutionPolicy(egress, createAddressRateLimiter(limits, now), { now });
}

type AccountWindow = { readonly expiresAt: number; count: number };

/** Uses the router's operation ID so path parameters and query strings share a quota. */
export function createAccountRateLimiter(
  limits: RateLimits,
  actors: ActorReader,
  now = () => performance.now(),
  policy?: InstitutionPolicy,
) {
  const windows = new Map<string, AccountWindow>();
  const log = createRateLimitLog();
  const retryAfter = (remainingMs: number) => Math.max(1, Math.ceil(remainingMs / 1000));

  function take(key: string, limit: number): number | undefined {
    const at = now();
    for (const [oldKey, oldWindow] of windows) {
      if (oldWindow.expiresAt > at) break;
      windows.delete(oldKey);
    }
    const active = windows.get(key);
    if (active !== undefined) {
      if (active.count >= limit) return retryAfter(active.expiresAt - at);
      active.count += 1;
      return;
    }
    // At capacity, keep active quotas until expiry instead of resetting one early.
    const oldest = windows.values().next().value;
    if (windows.size >= MAX_WINDOWS && oldest !== undefined)
      return retryAfter(oldest.expiresAt - at);
    windows.set(key, { expiresAt: at + WINDOW_MS, count: 1 });
  }

  function tooMany(response: ServerResponse, path: string, refusal: PolicyRefusal) {
    log({ route: path, bucket: refusal.bucket });
    response.setHeader("Retry-After", String(refusal.retryAfter));
    const { status, code } = TOO_MANY_REQUESTS.error;
    return refuse(response, status, code);
  }

  function limitRoute(route: Route): Route {
    const { contract, handle } = route;
    const limit = limits[classOf(contract.method, contract.path)].perAccount;
    const checksSession = needsIdleCheck(contract) && limit !== null;
    if (!checksSession && policy?.enabled !== true) return route;
    const submissionLimit = accountSubmissionLimit(contract.id);
    return {
      contract,
      async handle(request, response, params) {
        const deferred = policy?.deferred(request) === true;
        if (!checksSession) {
          // A route without a session check: a deferred request is unconfirmed traffic.
          const refusal = deferred ? policy?.unconfirmed(request) : undefined;
          if (refusal !== undefined) return tooMany(response, contract.path, refusal);
          return handle(request, response, params);
        }
        const token = sessionTokenFromCookie(request.headers.cookie);
        const actor = await sessionPrincipal(token, actors);
        if (actor.kind === "unverified") return refuse(response, 503, "unavailable");
        if (actor.kind === "signed-in") {
          // Synchronous after identity lookup, including under concurrent requests.
          const capped =
            deferred && submissionLimit !== null
              ? take(`policy ${contract.id} ${actor.scope}`, submissionLimit)
              : undefined;
          const retry = capped ?? take(`${contract.id} ${actor.scope}`, limit);
          if (retry !== undefined)
            return tooMany(response, contract.path, { retryAfter: retry, bucket: "per_account" });
          // Only a confirmed session takes from the profile of its egress.
          const refusal = deferred ? policy?.confirmed(request, contract) : undefined;
          if (refusal !== undefined) return tooMany(response, contract.path, refusal);
        } else if (deferred) {
          // A cookie alone proves nothing: without a session, the base limit of the address.
          const refusal = policy?.unconfirmed(request);
          if (refusal !== undefined) return tooMany(response, contract.path, refusal);
        }
        return handle(request, response, params);
      },
    };
  }

  return (routes: readonly Route[]): Route[] => routes.map(limitRoute);
}
