// SRV-NAT-POLITIKA: a separate traffic policy for a confirmed egress of an
// institution (a faculty NAT). The base limits of the public entrance stay as
// they are (DEFAULT_RATE_LIMITS of server/traffic and their variables);
// only a client IP inside a range of DUCTURA_RATE_LIMIT_EGRESS_POLICY gets the
// buckets of its profile. The address is the one the clientIp layer resolved
// (server/traffic client-ip.ts), never a header read here. Every bucket has a
// rate a minute and a starting capacity, two separate numbers. A refused
// request takes nothing, and every refusal carries Retry-After.
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";

import { sessionTokenFromCookie } from "../../session/index.ts";
import {
  type AllowedNetworks,
  classOf,
  clientIpOf,
  networkAllows,
  parseAllowedNetworks,
  type RateLimitDecision,
  type RateLimiter,
} from "../../traffic/index.ts";
import { LOGIN_COOKIE_MAX_AGE, LOGIN_COOKIE_NAME, loginAttemptOf } from "../index.ts";

export const EGRESS_POLICY_VARIABLE = "DUCTURA_RATE_LIMIT_EGRESS_POLICY";
export const EGRESS_PROFILES = ["300", "1000", "2000"] as const;
export type EgressProfile = (typeof EGRESS_PROFILES)[number];

/** Requests a minute and the tokens a bucket starts with (and holds at most). */
export type Rate = { readonly perMinute: number; readonly capacity: number };
export type ProfileCategory = "loginStart" | "callback" | "save" | "other" | "submit" | "status";
export type ProfileTotal = "aaiExchange" | "databaseEntry" | "teamChanges";

const rate = (perMinute: number, capacity: number): Rate => Object.freeze({ perMinute, capacity });

/** The buckets of one egress range by profile (orkestrator, 30. 11. 2026., Daniel). */
export const PROFILE_LIMITS: { readonly [P in EgressProfile]: Record<ProfileCategory, Rate> } =
  Object.freeze({
    "300": Object.freeze({
      loginStart: rate(360, 60),
      callback: rate(450, 90),
      save: rate(2400, 600),
      other: rate(12_000, 3000),
      submit: rate(450, 300),
      status: rate(900, 300),
    }),
    "1000": Object.freeze({
      loginStart: rate(1200, 200),
      callback: rate(1500, 300),
      save: rate(6000, 2000),
      other: rate(30_000, 10_000),
      submit: rate(1500, 1000),
      status: rate(3000, 1000),
    }),
    "2000": Object.freeze({
      loginStart: rate(2400, 400),
      callback: rate(3000, 600),
      save: rate(12_000, 4000),
      other: rate(60_000, 20_000),
      submit: rate(3000, 2000),
      status: rate(6000, 2000),
    }),
  });

/**
 * The total of a profile over all its ranges: the AAI exchange (a callback
 * with a return pass) and entry to the database (the callback and every
 * request with a session cookie, counted before the session is checked).
 * The fetch of team changes (IP-6) has a total of its own and takes nothing
 * from databaseEntry, so what may reach the database is the sum of the two.
 */
export const PROFILE_TOTALS: { readonly [P in EgressProfile]: Record<ProfileTotal, Rate> } =
  Object.freeze({
    "300": Object.freeze({
      aaiExchange: rate(450, 90),
      databaseEntry: rate(12_000, 3000),
      teamChanges: rate(12_000, 3000),
    }),
    "1000": Object.freeze({
      aaiExchange: rate(1500, 300),
      databaseEntry: rate(30_000, 10_000),
      teamChanges: rate(30_000, 10_000),
    }),
    "2000": Object.freeze({
      aaiExchange: rate(3000, 600),
      databaseEntry: rate(60_000, 20_000),
      teamChanges: rate(60_000, 20_000),
    }),
  });

/**
 * One session's share of the team changes total, counted before the session is
 * checked: one page that asks too often is refused before it takes from the
 * others behind the same egress.
 */
export const TEAM_CHANGES_PER_SESSION: Rate = rate(120, 60);

/** Per account a minute, on top of the existing account quotas. */
export const ACCOUNT_SUBMISSION_LIMITS = Object.freeze({ submit: 6, status: 12 });

const SUBMIT_ROUTE_IDS: ReadonlySet<string> = new Set([
  "submission.submit.post",
  "submission.submit-second.post",
  "submission.submit-third.post",
  "submission.submit-fourth.post",
]);
const STATUS_ROUTE_IDS: ReadonlySet<string> = new Set(["student.submission.get"]);

export const MAX_EGRESS_ENTRIES = 16;
export const MAX_EGRESS_POLICY_LENGTH = 1024;
const ENTRY_RE = /^([\dA-Fa-f:./]+)=(300|1000|2000)$/u;

type EgressEntry = {
  readonly index: number;
  readonly network: AllowedNetworks;
  readonly profile: EgressProfile;
};
/** A list only parseEgressPolicy makes. */
export type EgressPolicy = readonly EgressEntry[];
export const NO_EGRESS_POLICY: EgressPolicy = Object.freeze([]);

type Range = AllowedNetworks[number];
const overlaps = (a: Range, b: Range): boolean =>
  a.v === b.v && ((a.net & b.mask) === b.net || (b.net & a.mask) === a.net);

/**
 * `<address or CIDR>=<profile>` entries separated by commas, spaces allowed
 * around an entry, profile 300, 1000 or 2000. Ranges follow TRUSTED_PROXIES
 * (no host bits, nothing broader than /8 or /16) and may not overlap, so an
 * address has one profile. Unset or blank is no policy; null is unusable.
 */
export function parseEgressPolicy(text: string | undefined): EgressPolicy | null {
  if (text === undefined || text.trim() === "") return NO_EGRESS_POLICY;
  if (text.length > MAX_EGRESS_POLICY_LENGTH) return null;
  const parts = text.split(",");
  if (parts.length > MAX_EGRESS_ENTRIES) return null;
  const entries: EgressEntry[] = [];
  for (const [index, part] of parts.entries()) {
    const match = ENTRY_RE.exec(part.trim());
    if (match === null) return null;
    const network = parseAllowedNetworks(match[1]);
    const range = network?.[0];
    if (network === null || network.length !== 1 || range === undefined) return null;
    if (
      entries.some((entry) => entry.network[0] !== undefined && overlaps(entry.network[0], range))
    )
      return null;
    entries.push(Object.freeze({ index, network, profile: match[2] as EgressProfile }));
  }
  return Object.freeze(entries);
}

/** The policy from the environment; a bad value names the variable, never the value. */
export function readEgressPolicy(env: NodeJS.ProcessEnv): {
  readonly policy: EgressPolicy;
  readonly problems: readonly string[];
} {
  const policy = parseEgressPolicy(env[EGRESS_POLICY_VARIABLE]);
  if (policy !== null) return { policy, problems: [] };
  return {
    policy: NO_EGRESS_POLICY,
    problems: [
      `${EGRESS_POLICY_VARIABLE} must be comma-separated <address or CIDR>=<300|1000|2000> entries without overlap`,
    ],
  };
}

/** A refusal of the policy: whole seconds until the bucket has a token. */
export type PolicyRefusal = {
  readonly retryAfter: number;
  readonly bucket: "per_address" | "per_account";
};

export type InstitutionPolicy = {
  readonly enabled: boolean;
  /** Step 4: the base limiter outside the ranges, the profile inside them. */
  readonly limiter: RateLimiter;
  /** Was this request let through to have its session checked (cookie, inside a range)? */
  readonly deferred: (request: IncomingMessage) => boolean;
  /** After the session check: a confirmed session takes from its profile. */
  readonly confirmed: (
    request: IncomingMessage,
    contract: { readonly id: string; readonly method: string; readonly path: string },
  ) => PolicyRefusal | undefined;
  /** Not confirmed: the base limit of the address, as without a cookie. */
  readonly unconfirmed: (request: IncomingMessage) => PolicyRefusal | undefined;
};

export type InstitutionPolicyOptions = {
  /** Milliseconds; Date.now unless a test moves the clock. */
  readonly now?: () => number;
  readonly maxBuckets?: number;
  readonly maxPasses?: number;
};

/** One token is COST units, so whole-millisecond clocks keep the sums exact. */
const COST = 60_000;
type Bucket = { readonly units: number; readonly at: number };
type Buckets = Map<string, Bucket>;
type Take = { readonly buckets: Buckets; readonly id: string; readonly rate: Rate };
type Pass = {
  readonly entry: number;
  readonly startedAt: number;
  readonly expiresAt: number;
};

const LOGIN_PATH = "/api/v1/auth/login";
const CALLBACK_PATH = "/api/v1/auth/callback";

/** Requests whose login start the policy allowed, with the pass they may get. */
const LOGIN_STARTS = new WeakMap<IncomingMessage, (state: string, startedAt: number) => void>();

const hashOf = (value: string): string => createHash("sha256").update(value).digest("base64url");

export function pathOf(url: string | undefined): string {
  const target = typeof url === "string" ? url : "";
  const query = target.indexOf("?");
  return query < 0 ? target : target.slice(0, query);
}

function stateOf(url: string | undefined): string | undefined {
  const target = typeof url === "string" ? url : "";
  const query = target.indexOf("?");
  if (query < 0) return undefined;
  try {
    const states = new URLSearchParams(target.slice(query + 1)).getAll("state");
    return states.length === 1 ? states[0] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Called by the login route with the Set-Cookie lines of its answer: when the
 * policy allowed this login start, it issues a one-time return pass bound to
 * the OIDC state and the start of the attempt. Never throws.
 */
export function noteLoginAttempt(request: IncomingMessage, setCookies: readonly string[]): void {
  const issue = LOGIN_STARTS.get(request);
  if (issue === undefined) return;
  LOGIN_STARTS.delete(request);
  for (const line of setCookies) {
    const pair = line.split(";", 1)[0] ?? "";
    if (!pair.startsWith(`${LOGIN_COOKIE_NAME}=`)) continue;
    const attempt = loginAttemptOf(pair);
    if (attempt !== undefined) issue(attempt.state, attempt.startedAt);
    return;
  }
}

export function createInstitutionPolicy(
  policy: EgressPolicy,
  base: RateLimiter,
  options: InstitutionPolicyOptions = {},
): InstitutionPolicy {
  const now = options.now ?? Date.now;
  const maxBuckets = options.maxBuckets ?? 10_000;
  const maxPasses = options.maxPasses ?? 50_000;
  const buckets: Buckets = new Map();
  // Keyed by a session nobody has checked yet, so invented ones must never
  // push out a shared bucket: a map of its own, with a bound of its own.
  const sessionBuckets: Buckets = new Map();
  const passes = new Map<string, Pass>();
  const deferredEntries = new WeakMap<IncomingMessage, EgressEntry>();
  let last = -Infinity;

  const clock = (): number => {
    const read = now();
    const t = Number.isFinite(read) ? Math.max(read, last) : last;
    if (Number.isFinite(t)) last = t;
    return Number.isFinite(t) ? t : 0;
  };

  const entryOf = (request: IncomingMessage): EgressEntry | undefined => {
    const ip = clientIpOf(request);
    if (ip === null) return undefined;
    return policy.find((entry) => networkAllows(entry.network, ip));
  };

  const level = (bucket: Bucket | undefined, r: Rate, t: number): number => {
    if (bucket === undefined) return r.capacity * COST;
    return Math.min(r.capacity * COST, bucket.units + Math.max(0, t - bucket.at) * r.perMinute);
  };

  /** Takes one token from every bucket, or none and the longest wait. */
  function take(takes: readonly Take[], t: number): number | undefined {
    const levels = takes.map((one) => level(one.buckets.get(one.id), one.rate, t));
    let waitMs = 0;
    takes.forEach((one, i) => {
      const have = levels[i] ?? 0;
      if (have < COST) waitMs = Math.max(waitMs, (COST - have) / one.rate.perMinute);
    });
    if (waitMs > 0) return Math.min(60, Math.max(1, Math.ceil(waitMs / 1000)));
    takes.forEach((one, i) => {
      const { buckets } = one;
      buckets.delete(one.id);
      while (buckets.size >= maxBuckets) {
        const oldest = buckets.keys().next();
        if (oldest.done === true) break;
        buckets.delete(oldest.value);
      }
      buckets.set(one.id, { units: (levels[i] ?? 0) - COST, at: t });
    });
    return undefined;
  }

  const own = (entry: EgressEntry, category: ProfileCategory): Take => ({
    buckets,
    id: `${category} e${entry.index}`,
    rate: PROFILE_LIMITS[entry.profile][category],
  });
  const total = (entry: EgressEntry, name: ProfileTotal): Take => ({
    buckets,
    id: `${name} p${entry.profile}`,
    rate: PROFILE_TOTALS[entry.profile][name],
  });

  function issuePass(entry: EgressEntry, state: string, startedAt: number): void {
    const t = clock();
    for (const [key, pass] of passes) {
      if (pass.expiresAt > t && passes.size < maxPasses) break;
      passes.delete(key);
    }
    // As long as the attempt itself may live; read here, not at load (import cycle).
    const ttlMs = LOGIN_COOKIE_MAX_AGE * 1000;
    passes.set(hashOf(state), { entry: entry.index, startedAt, expiresAt: t + ttlMs });
  }

  /** The key of a valid pass for this callback, or undefined (forged, expired, another range). */
  function passOf(request: IncomingMessage, entry: EgressEntry, t: number): string | undefined {
    const state = stateOf(request.url);
    const attempt = loginAttemptOf(request.headers.cookie);
    if (state === undefined || attempt === undefined || attempt.state !== state) return undefined;
    const key = hashOf(state);
    const pass = passes.get(key);
    if (pass === undefined || pass.expiresAt <= t) return undefined;
    if (pass.entry !== entry.index || pass.startedAt !== attempt.startedAt) return undefined;
    return key;
  }

  const refused = (
    limitClass: RateLimitDecision["limitClass"],
    retryAfter: number,
  ): RateLimitDecision => ({ allowed: false, limitClass, bucket: "per_address", retryAfter });

  const limiter: RateLimiter = {
    check(request) {
      const entry = entryOf(request);
      if (entry === undefined) return base.check(request);
      const limitClass = classOf(request.method, request.url);
      const path = pathOf(request.url);
      const t = clock();
      if (limitClass === "login" && path === LOGIN_PATH) {
        const retry = take([own(entry, "loginStart")], t);
        if (retry !== undefined) return refused(limitClass, retry);
        LOGIN_STARTS.set(request, (state, startedAt) => issuePass(entry, state, startedAt));
        return { allowed: true, limitClass };
      }
      if (limitClass === "login" && path === CALLBACK_PATH) {
        const key = passOf(request, entry, t);
        if (key === undefined) return base.check(request);
        const retry = take(
          [own(entry, "callback"), total(entry, "aaiExchange"), total(entry, "databaseEntry")],
          t,
        );
        if (retry !== undefined) return refused(limitClass, retry);
        passes.delete(key);
        return { allowed: true, limitClass };
      }
      if (limitClass === "teamChanges") {
        const token = sessionTokenFromCookie(request.headers.cookie);
        if (typeof token !== "string" || token === "") return base.check(request);
        const session: Take = {
          buckets: sessionBuckets,
          id: hashOf(token),
          rate: TEAM_CHANGES_PER_SESSION,
        };
        const spent = level(sessionBuckets.get(session.id), session.rate, t) < COST;
        const retry = take([session, total(entry, "teamChanges")], t);
        if (retry !== undefined) {
          const bucket = spent ? "per_account" : "per_address";
          return { allowed: false, limitClass, bucket, retryAfter: retry };
        }
        deferredEntries.set(request, entry);
        return { allowed: true, limitClass };
      }
      if (limitClass === "save" || limitClass === "default") {
        const token = sessionTokenFromCookie(request.headers.cookie);
        if (typeof token !== "string" || token === "") return base.check(request);
        const retry = take([total(entry, "databaseEntry")], t);
        if (retry !== undefined) return refused(limitClass, retry);
        deferredEntries.set(request, entry);
        return { allowed: true, limitClass };
      }
      return base.check(request);
    },
  };

  return {
    enabled: policy.length > 0,
    limiter: policy.length > 0 ? limiter : base,
    deferred: (request) => deferredEntries.has(request),
    confirmed(request, contract) {
      const entry = deferredEntries.get(request);
      if (entry === undefined) return undefined;
      const limitClass = classOf(contract.method, contract.path);
      // Its total was taken before the session check; `other` stays for the rest.
      if (limitClass === "teamChanges") return undefined;
      const category: ProfileCategory = SUBMIT_ROUTE_IDS.has(contract.id)
        ? "submit"
        : STATUS_ROUTE_IDS.has(contract.id)
          ? "status"
          : limitClass === "save"
            ? "save"
            : "other";
      const retry = take([own(entry, category)], clock());
      return retry === undefined ? undefined : { retryAfter: retry, bucket: "per_address" };
    },
    unconfirmed(request) {
      const decision = base.check(request);
      return decision.allowed
        ? undefined
        : { retryAfter: decision.retryAfter, bucket: decision.bucket };
    },
  };
}

/**
 * The per-account cap of a route under the policy, or null when it has none.
 * The kind, not the route, names the quota: both submission versions share it.
 */
export function accountSubmissionLimit(
  contractId: string,
): { readonly kind: "submit" | "status"; readonly limit: number } | null {
  if (SUBMIT_ROUTE_IDS.has(contractId))
    return { kind: "submit", limit: ACCOUNT_SUBMISSION_LIMITS.submit };
  if (STATUS_ROUTE_IDS.has(contractId))
    return { kind: "status", limit: ACCOUNT_SUBMISSION_LIMITS.status };
  return null;
}
