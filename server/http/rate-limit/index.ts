import type { ServerResponse } from "node:http";

import { TOO_MANY_REQUESTS } from "../../contracts/index.ts";
import { type ActorReader, sessionPrincipal, sessionTokenFromCookie } from "../../session/index.ts";
import {
  classOf,
  createRateLimiter,
  limitsOf,
  type RateLimiter,
  type RateLimits,
} from "../../traffic/index.ts";
import { createRateLimitLog, refuse, type Route } from "../index.ts";
import { needsIdleCheck } from "../security/index.ts";

import {
  accountSubmissionLimit,
  createInstitutionPolicy,
  type EgressPolicy,
  type InstitutionPolicy,
  pathOf,
  type PolicyRefusal,
} from "./institution-policy.ts";

export { readRateLimitConfig } from "./config.ts";
export { createLiveRateLimits } from "./live-limits.ts";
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

/** Fixed limits, or the limits in force at the time of a request (ARH-S5g). */
type RateLimitSource = RateLimits | (() => RateLimits);

/** The existing early IP check, with account limits enforced on matched routes. */
export function createAddressRateLimiter(limits: RateLimitSource, now = Date.now) {
  return createRateLimiter({ limits, now, sessionTokenOf: () => undefined });
}

/** The path of platform.health.get, which the hosting platform asks. */
export const HEALTH_PATH = "/api/v1/health";

/**
 * The early check with the institution egress policy (SRV-NAT-POLITIKA) around
 * the base one. The health check counts on its own, against `healthLimits`: the
 * operator's limits, so that no stored setting decides whether it answers.
 */
export function createEgressRateLimiter(
  limits: RateLimitSource,
  egress: EgressPolicy,
  now = Date.now,
  healthLimits: RateLimits = typeof limits === "function" ? limits() : limits,
): InstitutionPolicy {
  const settled = createAddressRateLimiter(limits, now);
  const health = createAddressRateLimiter(healthLimits, now);
  const base: RateLimiter = {
    check: (request) => (pathOf(request.url) === HEALTH_PATH ? health : settled).check(request),
  };
  return createInstitutionPolicy(egress, base, { now });
}

type AccountWindow = { readonly expiresAt: number; count: number };

/** Uses the router's operation ID so path parameters and query strings share a quota. */
export function createAccountRateLimiter(
  limits: RateLimitSource,
  actors: ActorReader,
  now = () => performance.now(),
  policy?: InstitutionPolicy,
) {
  const windows = new Map<string, AccountWindow>();
  const log = createRateLimitLog();
  const retryAfter = (remainingMs: number) => Math.max(1, Math.ceil(remainingMs / 1000));

  /** The wait before a quota has a place, or undefined when it has one; takes nothing. */
  function wait(key: string, limit: number, at: number): number | undefined {
    for (const [oldKey, oldWindow] of windows) {
      if (oldWindow.expiresAt > at) break;
      windows.delete(oldKey);
    }
    const active = windows.get(key);
    if (active !== undefined)
      return active.count >= limit ? retryAfter(active.expiresAt - at) : undefined;
    // At capacity, keep active quotas until expiry instead of resetting one early.
    const oldest = windows.values().next().value;
    if (windows.size >= MAX_WINDOWS && oldest !== undefined)
      return retryAfter(oldest.expiresAt - at);
    return undefined;
  }

  /** Takes a place in every quota, or none and the longest wait (SRV-NAT-POLITIKA review). */
  function takeAll(quotas: readonly (readonly [string, number])[]): number | undefined {
    const at = now();
    const waits = quotas.map(([key, limit]) => wait(key, limit, at) ?? 0);
    const longest = Math.max(0, ...waits);
    if (longest > 0) return longest;
    for (const [key] of quotas) {
      const active = windows.get(key);
      if (active === undefined) windows.set(key, { expiresAt: at + WINDOW_MS, count: 1 });
      else active.count += 1;
    }
    return undefined;
  }

  function tooMany(response: ServerResponse, path: string, refusal: PolicyRefusal) {
    log({ route: path, bucket: refusal.bucket });
    response.setHeader("Retry-After", String(refusal.retryAfter));
    const { status, code } = TOO_MANY_REQUESTS.error;
    return refuse(response, status, code);
  }

  function limitRoute(route: Route): Route {
    const { contract, handle } = route;
    const limitClass = classOf(contract.method, contract.path);
    const limitNow = () =>
      limitsOf(typeof limits === "function" ? limits() : limits, limitClass).perAccount;
    // Whether a class counts accounts never changes, only how many requests it allows.
    const checksSession = needsIdleCheck(contract) && limitNow() !== null;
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
          // Synchronous after identity lookup, including under concurrent requests:
          // every account quota is checked, then the profile, and only then is
          // anything taken, so a refusal costs the account nothing.
          const limit = limitNow();
          const quotas: (readonly [string, number])[] = [];
          if (limit !== null) quotas.push([`${contract.id} ${actor.scope}`, limit]);
          // v1 and v2 of the submission share one policy quota per account.
          if (deferred && submissionLimit !== null)
            quotas.push([`policy ${submissionLimit.kind} ${actor.scope}`, submissionLimit.limit]);
          const at = now();
          const waits = quotas.map(([key, max]) => wait(key, max, at) ?? 0);
          const retry = Math.max(0, ...waits);
          if (retry > 0)
            return tooMany(response, contract.path, { retryAfter: retry, bucket: "per_account" });
          // Only a confirmed session takes from the profile of its egress.
          const refusal = deferred ? policy?.confirmed(request, contract) : undefined;
          if (refusal !== undefined) return tooMany(response, contract.path, refusal);
          takeAll(quotas);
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
