// ARH-S5g: a stored setting changes what the running server answers, per
// address and per account, over HTTP. The settings come from a fake reader and
// the clock of the limiters stands still; sessions and users are invented.
import { afterEach, expect, it, vi } from "vitest";

import { ROUTES } from "../../contracts/index.ts";
import { SESSION_COOKIE_NAME } from "../../session/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";
import {
  createAccountRateLimiter,
  createEgressRateLimiter,
  createLiveRateLimits,
  HEALTH_PATH,
  NO_EGRESS_POLICY,
  readRateLimitConfig,
} from "./index.ts";
import { RATE_LIMIT_REFRESH_MS } from "./live-limits.ts";

const HEALTH = "platform.health.get";

const PER_IP = "network.rate_limit_default_per_ip";
const PER_ACCOUNT = "network.rate_limit_default_per_account";
const ASSIGNMENTS = "/api/v1/student/assignments";
const SESSION = "a".repeat(43);

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
  vi.useRealTimers();
});

async function start(env: NodeJS.ProcessEnv = {}) {
  // Only the interval is fake: HTTP keeps its real timers.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const own = readRateLimitConfig(env).limits;
  const live = createLiveRateLimits(env, own, vi.fn());
  let read = async (): Promise<ReadonlyMap<string, unknown>> => new Map();
  live.start(() => read());
  const now = () => 0;
  const routes = ROUTES.filter(({ id }) => ["student.assignments.get", HEALTH].includes(id)).map(
    (contract) => ({
      contract,
      handle: async (_request: unknown, response: { writeHead(code: number): { end(): void } }) => {
        response.writeHead(200).end();
      },
    }),
  );
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({
      expectedOrigin: null,
      rateLimiter: createEgressRateLimiter(live.current, NO_EGRESS_POLICY, now, own).limiter,
    }),
    routes: createAccountRateLimiter(
      live.current,
      {
        currentActor: async () => ({ userId: "demo-a", institutionId: "demo-faculty" }),
        currentActorWithInstitution: async () => ({
          userId: null,
          institutionId: null,
          institutionSlug: null,
        }),
      },
      now,
    )(routes),
  });
  close = async () => {
    live.stop();
    await running.close();
  };
  return {
    /** What the next refresh reads, and that refresh. */
    async refresh(next: () => Promise<ReadonlyMap<string, unknown>>) {
      read = next;
      vi.advanceTimersByTime(RATE_LIMIT_REFRESH_MS);
      await new Promise((resolve) => setImmediate(resolve));
    },
    get: async (token?: string, path = ASSIGNMENTS) => {
      const headers = token === undefined ? {} : { cookie: `${SESSION_COOKIE_NAME}=${token}` };
      return (await fetch(`http://127.0.0.1:${running.port}${path}`, { headers })).status;
    },
  };
}

const tally = (statuses: number[], status: number) => statuses.filter((s) => s === status).length;

it("applies a changed limit per address, also to concurrent requests", async () => {
  const { get, refresh } = await start();
  expect(await get()).toBe(200);
  await refresh(async () => new Map([[PER_IP, 750]]));
  const statuses = await Promise.all(Array.from({ length: 760 }, () => get()));
  expect([tally(statuses, 200), tally(statuses, 429)]).toEqual([750, 10]);
});

it("applies a changed limit per account, also to concurrent requests", async () => {
  const { get, refresh } = await start();
  await refresh(async () => new Map([[PER_ACCOUNT, 75]]));
  const statuses = await Promise.all(Array.from({ length: 80 }, () => get(SESSION)));
  expect([tally(statuses, 200), tally(statuses, 429)]).toEqual([75, 5]);
  await refresh(async () => new Map([[PER_ACCOUNT, 76]]));
  expect([await get(SESSION), await get(SESSION)]).toEqual([200, 429]);
});

it("still limits, and still answers, when the database fails or never answers", async () => {
  const { get, refresh } = await start();
  await refresh(async () => new Map([[PER_IP, 750]]));
  await refresh(async () => {
    throw new Error("synthetic");
  });
  const statuses = await Promise.all(Array.from({ length: 749 }, () => get()));
  expect(tally(statuses, 200)).toBe(749);
  await refresh(() => new Promise(() => undefined));
  expect([await get(), await get()]).toEqual([200, 429]);
});

it("answers the health check by the server's own limit, whatever is stored", async () => {
  expect(ROUTES.find(({ id }) => id === HEALTH)?.path).toBe(HEALTH_PATH);
  const { get, refresh } = await start({ ["DUCTURA_RATE_LIMIT_DEFAULT_PER_IP"]: "800" });
  await refresh(async () => new Map([[PER_IP, 750]]));
  await Promise.all(Array.from({ length: 750 }, () => get()));
  expect(await get()).toBe(429);
  const health = await Promise.all(
    Array.from({ length: 801 }, () => get(undefined, `${HEALTH_PATH}?probe=1`)),
  );
  expect([tally(health, 200), tally(health, 429)]).toEqual([800, 1]);
});
