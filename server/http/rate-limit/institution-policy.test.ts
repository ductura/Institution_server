// SRV-NAT-POLITIKA: the egress policy with an injected clock. Addresses are
// only from the documentation ranges of RFC 5737; every value is invented.
import type { IncomingMessage } from "node:http";

import { describe, expect, it } from "vitest";

import { SESSION_COOKIE_NAME } from "../../session/index.ts";
import { clientIpLayer, DEFAULT_RATE_LIMITS, NO_TRUSTED_PROXIES } from "../../traffic/index.ts";
import { LOGIN_COOKIE_NAME } from "../index.ts";
import {
  createEgressRateLimiter,
  EGRESS_POLICY_VARIABLE,
  noteLoginAttempt,
  parseEgressPolicy,
  readRateLimitConfig,
} from "./index.ts";
import {
  type EgressProfile,
  PROFILE_LIMITS,
  PROFILE_TOTALS,
  readEgressPolicy,
} from "./institution-policy.ts";

const INSIDE = "198.51.100.23";
const OTHER_RANGE = "203.0.113.9";
const OUTSIDE = "192.0.2.77";
const SESSION = "s".repeat(43);
const SAVE = { id: "evidence.commit.post", method: "POST", path: "/api/v1/evidence/commit" };
const SUBMIT = {
  id: "submission.submit-second.post",
  method: "POST",
  path: "/api/v1/submission/v2",
};
const STATUS = {
  id: "student.submission.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/submission",
};

async function request(
  ip: string,
  method: string,
  url: string,
  cookie?: string,
): Promise<IncomingMessage> {
  const message = {
    method,
    url,
    headers: cookie === undefined ? {} : { cookie },
    socket: { remoteAddress: ip },
  } as unknown as IncomingMessage;
  await clientIpLayer(NO_TRUSTED_PROXIES)(message);
  return message;
}

function setup(profile: EgressProfile = "300", text?: string) {
  let time = 1_000_000;
  const policy = parseEgressPolicy(text ?? `198.51.100.0/24=${profile}, 203.0.113.0/28=2000`);
  if (policy === null) throw new Error("test policy must parse");
  const egress = createEgressRateLimiter(readRateLimitConfig({}).limits, policy, () => time);
  return {
    egress,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

let attempts = 0;
/** The attempt cookie value as auth-flow writes it, with invented random values. */
function attemptCookie(startedAt: number) {
  attempts += 1;
  const state = `st${String(attempts).padStart(41, "0")}`;
  const value = Buffer.from(
    JSON.stringify({
      v: 1,
      state,
      nonce: "n".repeat(43),
      codeVerifier: "v".repeat(43),
      returnTo: "/",
      startedAt,
    }),
  ).toString("base64url");
  return { state, cookie: `${LOGIN_COOKIE_NAME}=${value}` };
}

/** A login start through the policy, its pass issued as the login route does. */
async function startLogin(egress: ReturnType<typeof setup>["egress"], ip = INSIDE) {
  const start = await request(ip, "GET", "/api/v1/auth/login");
  const decision = egress.limiter.check(start);
  const attempt = attemptCookie(1_700_000_000);
  noteLoginAttempt(start, [`${attempt.cookie}; Path=/; Secure; HttpOnly; Max-Age=300`]);
  return { decision, ...attempt };
}

const callback = (state: string, cookie: string, ip = INSIDE) =>
  request(ip, "GET", `/api/v1/auth/callback?code=c&state=${state}`, cookie);

/** Sixteen ranges of RFC 5737 (198.51.100.0/24 in /28 pieces), the most a policy holds. */
const SIXTEEN_RANGES = Array.from({ length: 16 }, (_, i) => `198.51.100.${i * 16}/28=300`);

describe("parseEgressPolicy", () => {
  it("holds up to sixteen ranges", () => {
    expect(parseEgressPolicy(SIXTEEN_RANGES.join(","))).toHaveLength(16);
  });

  it("is off when unset or blank", () => {
    expect(parseEgressPolicy(undefined)).toEqual([]);
    expect(parseEgressPolicy("  ")).toEqual([]);
    expect(readEgressPolicy({}).problems).toEqual([]);
  });

  it("reads ranges with their profiles", () => {
    const policy = parseEgressPolicy("198.51.100.0/24=300,203.0.113.7=1000, 2001:db8::/32=2000");
    expect(policy?.map((entry) => entry.profile)).toEqual(["300", "1000", "2000"]);
  });

  it.each([
    "198.51.100.0/24",
    "198.51.100.0/24=500",
    "198.51.100.0/24=300,",
    "198.51.100.1/24=300",
    "10.0.0.0/7=300",
    "198.51.100.0/24=300,198.51.100.128/25=1000",
    "198.51.100.0/24 = 300",
    "198.51.100.0/24=300;203.0.113.0/24=300",
    "not-an-address=300",
    [...SIXTEEN_RANGES, "203.0.113.0/28=300"].join(","),
  ])("refuses %j and names the variable, never the value", (value) => {
    expect(parseEgressPolicy(value)).toBeNull();
    const { policy, problems } = readEgressPolicy({ [EGRESS_POLICY_VARIABLE]: value });
    expect(policy).toEqual([]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(EGRESS_POLICY_VARIABLE);
    expect(problems[0]).not.toContain(value);
  });

  it("refuses the start through readRateLimitConfig", () => {
    const config = readRateLimitConfig({ [EGRESS_POLICY_VARIABLE]: "198.51.100.1/24=300" });
    expect(config.egress).toEqual([]);
    expect(config.problems).toHaveLength(1);
  });
});

describe("addresses outside every range", () => {
  it("keep the base login limit of 30 a minute", async () => {
    const { egress } = setup();
    for (let i = 0; i < DEFAULT_RATE_LIMITS.login.perIp; i += 1) {
      expect(
        egress.limiter.check(await request(OUTSIDE, "GET", "/api/v1/auth/login")).allowed,
      ).toBe(true);
    }
    const refused = egress.limiter.check(await request(OUTSIDE, "GET", "/api/v1/auth/login"));
    expect(refused).toMatchObject({ allowed: false, bucket: "per_address" });
    expect(refused.allowed === false && refused.retryAfter).toBeGreaterThanOrEqual(1);
  });

  it("are never deferred, a session cookie included", async () => {
    const { egress } = setup();
    const save = await request(OUTSIDE, "POST", SAVE.path, `${SESSION_COOKIE_NAME}=${SESSION}`);
    expect(egress.limiter.check(save).allowed).toBe(true);
    expect(egress.deferred(save)).toBe(false);
  });

  it("without a policy the limiter is the base one", () => {
    const off = createEgressRateLimiter(readRateLimitConfig({}).limits, []);
    expect(off.enabled).toBe(false);
  });
});

describe.each(["300", "1000", "2000"] as const)("profile %s", (profile) => {
  const limits = PROFILE_LIMITS[profile];

  it("lets logins spread over a minute through, past the base 30", async () => {
    const { egress, advance } = setup(profile);
    const step = 60_000 / limits.loginStart.perMinute;
    for (let i = 0; i < limits.loginStart.perMinute; i += 1) {
      expect((await startLogin(egress)).decision.allowed).toBe(true);
      advance(step);
    }
  });

  it("refuses a login burst past its capacity with Retry-After", async () => {
    const { egress } = setup(profile);
    for (let i = 0; i < limits.loginStart.capacity; i += 1) {
      expect((await startLogin(egress)).decision.allowed).toBe(true);
    }
    const refused = (await startLogin(egress)).decision;
    expect(refused.allowed).toBe(false);
    expect(refused.allowed === false && refused.retryAfter).toBeGreaterThanOrEqual(1);
  });

  it("takes two waves of saves from confirmed sessions", async () => {
    const { egress, advance } = setup(profile);
    for (let wave = 0; wave < 2; wave += 1) {
      for (let i = 0; i < limits.save.capacity; i += 1) {
        const save = await request(INSIDE, "POST", SAVE.path, `${SESSION_COOKIE_NAME}=${SESSION}`);
        expect(egress.limiter.check(save).allowed).toBe(true);
        expect(egress.deferred(save)).toBe(true);
        expect(egress.confirmed(save, SAVE)).toBeUndefined();
      }
      const over = await request(INSIDE, "POST", SAVE.path, `${SESSION_COOKIE_NAME}=${SESSION}`);
      expect(egress.limiter.check(over).allowed).toBe(true);
      expect(egress.confirmed(over, SAVE)?.retryAfter).toBeGreaterThanOrEqual(1);
      advance(60_000);
    }
  });

  it("accepts submissions at the deadline after reads congest their own bucket", async () => {
    const { egress } = setup(profile);
    const cookie = `${SESSION_COOKIE_NAME}=${SESSION}`;
    for (let i = 0; i < limits.status.capacity; i += 1) {
      const read = await request(
        INSIDE,
        "GET",
        "/api/v1/student/assignments/a1/submission",
        cookie,
      );
      egress.limiter.check(read);
      expect(egress.confirmed(read, STATUS)).toBeUndefined();
    }
    const congested = await request(
      INSIDE,
      "GET",
      "/api/v1/student/assignments/a1/submission",
      cookie,
    );
    egress.limiter.check(congested);
    expect(egress.confirmed(congested, STATUS)).toBeDefined();
    for (let i = 0; i < limits.submit.capacity; i += 1) {
      const submit = await request(INSIDE, "POST", SUBMIT.path, cookie);
      expect(egress.limiter.check(submit).allowed).toBe(true);
      expect(egress.confirmed(submit, SUBMIT)).toBeUndefined();
    }
  });

  it("gives the wider return quota only with a valid pass", async () => {
    const { egress } = setup(profile);
    // As many as the login start lets through at once, well past the base 30.
    const burst = Math.min(limits.callback.capacity, limits.loginStart.capacity);
    expect(burst).toBeGreaterThan(DEFAULT_RATE_LIMITS.login.perIp);
    for (let i = 0; i < burst; i += 1) {
      const { state, cookie } = await startLogin(egress);
      expect(egress.limiter.check(await callback(state, cookie)).allowed).toBe(true);
    }
  });
});

describe("the return pass", () => {
  const BASE = DEFAULT_RATE_LIMITS.login.perIp;

  /** Callbacks with the given attempt until the base limit refuses one. */
  async function strictCount(
    egress: ReturnType<typeof setup>["egress"],
    make: () => Promise<IncomingMessage>,
  ) {
    let allowed = 0;
    for (let i = 0; i <= BASE + 5; i += 1) {
      if (egress.limiter.check(await make()).allowed) allowed += 1;
    }
    return allowed;
  }

  it("a forged state stays in the strict quota", async () => {
    const { egress } = setup("2000");
    const allowed = await strictCount(egress, async () => {
      const { state, cookie } = attemptCookie(1_700_000_000);
      return callback(state, cookie);
    });
    expect(allowed).toBe(BASE);
  });

  it("an expired pass stays in the strict quota", async () => {
    const { egress, advance } = setup("2000");
    const started = await Promise.all(Array.from({ length: BASE + 6 }, () => startLogin(egress)));
    advance(300_001);
    let next = 0;
    const allowed = await strictCount(egress, async () => {
      const one = started[next++];
      if (one === undefined) throw new Error("too few attempts");
      return callback(one.state, one.cookie);
    });
    expect(allowed).toBe(BASE);
  });

  it("is used once, binds the attempt and its range", async () => {
    const { egress } = setup("2000");
    const { state, cookie } = await startLogin(egress);
    // A state in the query that differs from the attempt cookie.
    expect(egress.limiter.check(await callback(`${state}x`, cookie)).allowed).toBe(true);
    // From another configured range: strict (its own address), and the pass stays.
    const other = await callback(state, cookie, OTHER_RANGE);
    expect(egress.limiter.check(other).allowed).toBe(true);
    expect(egress.limiter.check(await callback(state, cookie)).allowed).toBe(true);
    // Used: a replay counts as strict like any other callback.
    const replays = await strictCount(egress, () => callback(state, cookie));
    // The mismatched state above already took from the base bucket of INSIDE.
    expect(replays).toBe(BASE - 1);
  });

  it("is not issued for a login start outside the ranges", async () => {
    const { egress } = setup("2000");
    const allowed = await strictCount(egress, async () => {
      const { state, cookie } = await startLogin(egress, OUTSIDE);
      return callback(state, cookie, OUTSIDE);
    });
    // The login starts and the callbacks share the base login bucket, half each.
    expect(allowed).toBe(BASE / 2);
  });
});

describe("the totals of a profile over its ranges", () => {
  // Two ranges of profile 300: the totals are shared, the buckets per range are not.
  const TWO_RANGES = "198.51.100.0/24=300, 203.0.113.0/28=300";
  const totals = PROFILE_TOTALS["300"];
  const cookie = `${SESSION_COOKIE_NAME}=${SESSION}`;

  it("share the AAI exchange; a refusal by it costs nothing and carries Retry-After", async () => {
    const { egress, advance } = setup("300", TWO_RANGES);
    const fromA = await Promise.all(Array.from({ length: 60 }, () => startLogin(egress)));
    const fromB = await Promise.all(
      Array.from({ length: 60 }, () => startLogin(egress, OTHER_RANGE)),
    );
    for (const { state, cookie: attempt } of fromA) {
      expect(egress.limiter.check(await callback(state, attempt)).allowed).toBe(true);
    }
    const restOfB = totals.aaiExchange.capacity - fromA.length;
    for (const { state, cookie: attempt } of fromB.slice(0, restOfB)) {
      expect(egress.limiter.check(await callback(state, attempt, OTHER_RANGE)).allowed).toBe(true);
    }
    // B's own return bucket (90) still has room; the shared total (90) has none.
    const next = fromB[restOfB];
    if (next === undefined) throw new Error("too few attempts");
    const refused = egress.limiter.check(await callback(next.state, next.cookie, OTHER_RANGE));
    expect(refused).toMatchObject({ allowed: false, bucket: "per_address" });
    expect(refused.allowed === false && refused.retryAfter).toBeGreaterThanOrEqual(1);
    // One token of the total later the same pass goes through: the refusal took nothing.
    advance(Math.ceil(60_000 / totals.aaiExchange.perMinute));
    expect(egress.limiter.check(await callback(next.state, next.cookie, OTHER_RANGE)).allowed).toBe(
      true,
    );
    const after = fromB[restOfB + 1];
    if (after === undefined) throw new Error("too few attempts");
    expect(
      egress.limiter.check(await callback(after.state, after.cookie, OTHER_RANGE)).allowed,
    ).toBe(false);
  });

  it("caps saves and other requests of both ranges together at the database entry", async () => {
    const { egress, advance } = setup("300", TWO_RANGES);
    const half = totals.databaseEntry.capacity / 2;
    for (const ip of [INSIDE, OTHER_RANGE]) {
      for (let i = 0; i < half; i += 1) {
        const other = await request(ip, "GET", "/api/v1/student/assignments", cookie);
        expect(egress.limiter.check(other).allowed).toBe(true);
      }
    }
    // A's save bucket (600) and other bucket (3000) both have room; the total does not.
    const save = await request(INSIDE, "POST", SAVE.path, cookie);
    const refused = egress.limiter.check(save);
    expect(refused).toMatchObject({ allowed: false, bucket: "per_address" });
    expect(refused.allowed === false && refused.retryAfter).toBeGreaterThanOrEqual(1);
    expect(egress.deferred(save)).toBe(false);
    // One token of the total later exactly one more passes.
    advance(Math.ceil(60_000 / totals.databaseEntry.perMinute));
    const again = await request(INSIDE, "POST", SAVE.path, cookie);
    expect(egress.limiter.check(again).allowed).toBe(true);
    expect(egress.confirmed(again, SAVE)).toBeUndefined();
    const third = await request(OTHER_RANGE, "POST", SAVE.path, cookie);
    expect(egress.limiter.check(third).allowed).toBe(false);
  });
});

describe("unconfirmed traffic from a range", () => {
  it("without a session cookie takes the base save limit", async () => {
    const { egress } = setup("2000");
    let allowed = 0;
    for (let i = 0; i < DEFAULT_RATE_LIMITS.save.perIp + 5; i += 1) {
      if (egress.limiter.check(await request(INSIDE, "POST", SAVE.path)).allowed) allowed += 1;
    }
    expect(allowed).toBe(DEFAULT_RATE_LIMITS.save.perIp);
  });

  it("with a cookie but no session takes the base limit after the check", async () => {
    const { egress } = setup("2000");
    let refusedAt = -1;
    for (let i = 0; i < DEFAULT_RATE_LIMITS.save.perIp + 5 && refusedAt < 0; i += 1) {
      const save = await request(INSIDE, "POST", SAVE.path, `${SESSION_COOKIE_NAME}=${SESSION}`);
      expect(egress.limiter.check(save).allowed).toBe(true);
      if (egress.unconfirmed(save) !== undefined) refusedAt = i;
    }
    expect(refusedAt).toBe(DEFAULT_RATE_LIMITS.save.perIp);
  });
});
