// IP-6: the fetch of team changes has limits of its own, so it never takes from
// a save or a login. Addresses are from RFC 5737; every session is invented.
import type { IncomingMessage } from "node:http";

import { describe, expect, it } from "vitest";

import { ROUTES } from "../../contracts/index.ts";
import { SESSION_COOKIE_NAME } from "../../session/index.ts";
import {
  classOf,
  clientIpLayer,
  DEFAULT_RATE_LIMITS,
  FIXED_RATE_LIMITS,
  limitsOf,
  NO_TRUSTED_PROXIES,
} from "../../traffic/index.ts";
import { LOGIN_COOKIE_NAME } from "../index.ts";
import {
  createEgressRateLimiter,
  noteLoginAttempt,
  parseEgressPolicy,
  readRateLimitConfig,
} from "./index.ts";
import { EGRESS_PROFILES, PROFILE_TOTALS, TEAM_CHANGES_PER_SESSION } from "./institution-policy.ts";

const RANGE_A = "198.51.100.23";
const RANGE_B = "203.0.113.9";
const WIDE = "192.0.2.77";
const FETCH = {
  id: "evidence.team-changes.post",
  method: "POST",
  path: "/api/v1/evidence/team-changes",
};
const SAVE = { id: "evidence.commit.post", method: "POST", path: "/api/v1/evidence/commit" };
const TOTAL = PROFILE_TOTALS["300"].teamChanges;
const DEFAULT_PER_IP = "DUCTURA_RATE_LIMIT_DEFAULT_PER_IP";
const BASE_LOGIN = DEFAULT_RATE_LIMITS.login.perIp;

/** Two ranges share the totals of profile 300; the third has a profile of its own. */
const RANGES = "198.51.100.0/24=300, 203.0.113.0/28=300, 192.0.2.0/24=2000";
const session = (n: number) => `${SESSION_COOKIE_NAME}=${`s${String(n).padStart(42, "0")}`}`;

async function request(ip: string, method: string, url: string, cookie?: string) {
  const message = {
    method,
    url,
    headers: cookie === undefined ? {} : { cookie },
    socket: { remoteAddress: ip },
  } as unknown as IncomingMessage;
  await clientIpLayer(NO_TRUSTED_PROXIES)(message);
  return message;
}

function setup(ranges = RANGES) {
  let time = 1_000_000;
  const policy = parseEgressPolicy(ranges);
  if (policy === null) throw new Error("test policy must parse");
  const egress = createEgressRateLimiter(readRateLimitConfig({}).limits, policy, () => time);
  const check = async (ip: string, path: string, cookie?: string) =>
    egress.limiter.check(await request(ip, "POST", path, cookie));
  let attempts = 0;
  return {
    egress,
    advance: (ms: number) => {
      time += ms;
    },
    fetch: (ip: string, cookie?: string) => check(ip, FETCH.path, cookie),
    save: (ip: string, cookie?: string) => check(ip, SAVE.path, cookie),
    /** A login start and its return, both through the policy. */
    login: async (ip: string) => {
      attempts += 1;
      const state = `st${String(attempts).padStart(41, "0")}`;
      const value = Buffer.from(
        JSON.stringify({
          v: 1,
          state,
          nonce: "n".repeat(43),
          codeVerifier: "v".repeat(43),
          returnTo: "/",
          startedAt: 1_700_000_000,
        }),
      ).toString("base64url");
      const cookie = `${LOGIN_COOKIE_NAME}=${value}`;
      const start = await request(ip, "GET", "/api/v1/auth/login");
      const started = egress.limiter.check(start);
      noteLoginAttempt(start, [`${cookie}; Path=/; Secure; HttpOnly; Max-Age=300`]);
      const url = `/api/v1/auth/callback?code=c&state=${state}`;
      return { started, back: egress.limiter.check(await request(ip, "GET", url, cookie)) };
    },
  };
}

type Setup = ReturnType<typeof setup>;

/** Spends the whole total of profile 300 from the first range, a new session per request. */
async function spendTotal(to: Setup) {
  for (let i = 0; i < TOTAL.capacity; i += 1) {
    expect((await to.fetch(RANGE_A, session(i))).allowed).toBe(true);
  }
}

describe("the class of the route", () => {
  it("is the one of the contract, and is neither a save nor the default", () => {
    const contract = ROUTES.find(({ id }) => id === FETCH.id);
    expect(contract).toMatchObject({ method: FETCH.method, path: FETCH.path });
    expect(classOf(FETCH.method, FETCH.path)).toBe("teamChanges");
    expect(classOf(SAVE.method, SAVE.path)).toBe("save");
  });

  it("keeps its limits whatever the settings say", () => {
    const { limits } = readRateLimitConfig({ [DEFAULT_PER_IP]: "4" });
    expect(limitsOf(limits, "teamChanges")).toEqual({ perIp: 1200, perAccount: 120 });
    expect(limitsOf(limits, "default").perIp).toBe(4);
  });

  it.each(EGRESS_PROFILES)("profile %s adds at most its database entry once more", (profile) => {
    const { teamChanges, databaseEntry } = PROFILE_TOTALS[profile];
    expect(teamChanges.perMinute).toBeLessThanOrEqual(databaseEntry.perMinute);
    expect(teamChanges.capacity).toBeLessThanOrEqual(databaseEntry.capacity);
  });
});

describe("the total of a profile", () => {
  it("refuses fetches from every range of the profile, never a save or a login", async () => {
    const to = setup();
    await spendTotal(to);
    for (const ip of [RANGE_A, RANGE_B]) {
      expect(await to.fetch(ip, session(900_000))).toMatchObject({
        allowed: false,
        limitClass: "teamChanges",
        bucket: "per_address",
        retryAfter: 1,
      });
      const save = await request(ip, SAVE.method, SAVE.path, session(1));
      expect(to.egress.limiter.check(save).allowed).toBe(true);
      expect(to.egress.confirmed(save, SAVE)).toBeUndefined();
      const { started, back } = await to.login(ip);
      expect([started.allowed, back.allowed]).toEqual([true, true]);
    }
    // Another profile has a total of its own.
    expect((await to.fetch(WIDE, session(900_001))).allowed).toBe(true);
  });

  it("takes a session that is not valid too, and leaves the database entry whole", async () => {
    const to = setup();
    let pastBase = 0;
    for (let i = 0; i < TOTAL.capacity; i += 1) {
      const fetch = await request(RANGE_A, FETCH.method, FETCH.path, session(i));
      expect(to.egress.limiter.check(fetch).allowed).toBe(true);
      if (to.egress.unconfirmed(fetch) !== undefined) pastBase += 1;
    }
    // After the check fails, the strict limit of the address holds as well.
    expect(pastBase).toBe(TOTAL.capacity - FIXED_RATE_LIMITS.teamChanges.perIp);
    expect((await to.fetch(RANGE_B, session(900_000))).allowed).toBe(false);
    for (let i = 0; i < PROFILE_TOTALS["300"].databaseEntry.capacity; i += 1) {
      expect((await to.save(RANGE_A, session(i))).allowed).toBe(true);
    }
    expect((await to.save(RANGE_A, session(1))).allowed).toBe(false);
  });

  it("is untouched by saves that spent the database entry", async () => {
    const to = setup();
    for (let i = 0; i < PROFILE_TOTALS["300"].databaseEntry.capacity; i += 1) {
      expect((await to.save(RANGE_A, session(i))).allowed).toBe(true);
    }
    expect((await to.save(RANGE_A, session(1))).allowed).toBe(false);
    expect((await to.fetch(RANGE_A, session(1))).allowed).toBe(true);
  });

  it("a refusal by it costs the session nothing", async () => {
    const to = setup();
    await spendTotal(to);
    const late = session(900_000);
    for (let i = 0; i < 200; i += 1) expect((await to.fetch(RANGE_B, late)).allowed).toBe(false);
    // Enough of the total for one whole burst, far less than a burst of the session.
    to.advance(Math.ceil((TEAM_CHANGES_PER_SESSION.capacity * 60_000) / TOTAL.perMinute));
    for (let i = 0; i < TEAM_CHANGES_PER_SESSION.capacity; i += 1) {
      expect((await to.fetch(RANGE_B, late)).allowed).toBe(true);
    }
  });

  it("does not take from the bucket of confirmed reads", async () => {
    const { egress } = setup();
    const fetch = await request(RANGE_A, FETCH.method, FETCH.path, session(1));
    expect(egress.limiter.check(fetch).allowed).toBe(true);
    expect(egress.confirmed(fetch, FETCH)).toBeUndefined();
  });
});

describe("the share of one session", () => {
  it("holds a flood to 60 at once and 120 a minute", async () => {
    const to = setup();
    let allowed = 0;
    for (let i = 0; i < 1000; i += 1) {
      if ((await to.fetch(RANGE_A, session(1))).allowed) allowed += 1;
    }
    expect(allowed).toBe(60);
    // Ten a second for a minute: what gets through is the refill.
    allowed = 0;
    for (let i = 0; i < 600; i += 1) {
      to.advance(100);
      if ((await to.fetch(RANGE_A, session(1))).allowed) allowed += 1;
    }
    expect(allowed).toBe(120);
    expect(await to.fetch(RANGE_A, session(1))).toMatchObject({
      allowed: false,
      bucket: "per_account",
      retryAfter: 1,
    });
  });

  it("takes nothing from others once it is spent", async () => {
    const to = setup();
    let allowed = 0;
    for (let i = 0; i < TOTAL.capacity * 2; i += 1) {
      if ((await to.fetch(RANGE_A, session(1))).allowed) allowed += 1;
    }
    // Everything but the 60 of the flood is still there for the others.
    for (let i = allowed; i < TOTAL.capacity; i += 1) {
      expect((await to.fetch(RANGE_B, session(1000 + i))).allowed).toBe(true);
    }
    expect((await to.fetch(RANGE_B, session(900_000))).allowed).toBe(false);
  });

  it("invented sessions never bring a spent AAI exchange back", async () => {
    const to = setup();
    const exchange = PROFILE_TOTALS["300"].aaiExchange.capacity;
    for (let i = 0; i < exchange; i += 1) {
      const { back } = await to.login(i < exchange / 2 ? RANGE_A : RANGE_B);
      expect(back.allowed).toBe(true);
    }
    // Only the exchange is spent: both ranges still have returns of their own left.
    const spent = [(await to.login(RANGE_A)).back, (await to.login(RANGE_B)).back];
    expect(spent.map(({ allowed }) => allowed)).toEqual([false, false]);
    // More sessions than a map of buckets holds (10,000), all in the same instant.
    for (let i = 0; i < 10_500; i += 1) {
      expect((await to.fetch(WIDE, session(i))).allowed).toBe(true);
    }
    expect((await to.login(RANGE_A)).back.allowed).toBe(false);
    expect((await to.login(RANGE_B)).back.allowed).toBe(false);
  });
});

describe("requests the total does not count", () => {
  it("without a cookie take the fetch limit of the address alone", async () => {
    const to = setup();
    const { perIp } = FIXED_RATE_LIMITS.teamChanges;
    for (let i = 0; i < perIp; i += 1) expect((await to.fetch(RANGE_A)).allowed).toBe(true);
    expect(await to.fetch(RANGE_A)).toMatchObject({ allowed: false, limitClass: "teamChanges" });
    await spendTotal(to);
    // The address still saves and logs in with its base limits.
    expect((await to.save(RANGE_A)).allowed).toBe(true);
  });

  it("outside every range take 1200 a minute per address, apart from saves", async () => {
    const to = setup("198.51.100.0/24=300");
    const { perIp } = FIXED_RATE_LIMITS.teamChanges;
    for (let i = 0; i < perIp; i += 1) {
      expect((await to.fetch(WIDE, session(i))).allowed).toBe(true);
    }
    expect((await to.fetch(WIDE, session(1))).allowed).toBe(false);
    for (let i = 0; i < DEFAULT_RATE_LIMITS.save.perIp; i += 1) {
      expect((await to.save(WIDE, session(1))).allowed).toBe(true);
    }
    for (let i = 0; i < BASE_LOGIN / 2; i += 1) {
      expect((await to.login(WIDE)).back.allowed).toBe(true);
    }
  });
});
