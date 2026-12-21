// ARH-S5g: a stored setting changes what the running server answers, per
// address and per account, over HTTP. The settings come from a fake reader and
// the clock of the limiters stands still; sessions and users are invented.
import { afterEach, expect, it, vi } from "vitest";

import { ROUTES } from "../../contracts/index.ts";
import { SESSION_COOKIE_NAME } from "../../session/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";
import {
  createAccountRateLimiter,
  createAddressRateLimiter,
  createLiveRateLimits,
  readRateLimitConfig,
} from "./index.ts";
import { RATE_LIMIT_REFRESH_MS } from "./live-limits.ts";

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

async function start() {
  // Only the interval is fake: HTTP keeps its real timers.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const live = createLiveRateLimits({}, readRateLimitConfig({}).limits, vi.fn());
  let read = async (): Promise<ReadonlyMap<string, unknown>> => new Map();
  live.start(() => read());
  const now = () => 0;
  const routes = ROUTES.filter(({ id }) => id === "student.assignments.get").map((contract) => ({
    contract,
    handle: async (_request: unknown, response: { writeHead(code: number): { end(): void } }) => {
      response.writeHead(200).end();
    },
  }));
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({
      expectedOrigin: null,
      rateLimiter: createAddressRateLimiter(live.current, now),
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
    get: async (token?: string) => {
      const headers = token === undefined ? {} : { cookie: `${SESSION_COOKIE_NAME}=${token}` };
      return (await fetch(`http://127.0.0.1:${running.port}${ASSIGNMENTS}`, { headers })).status;
    },
  };
}

const tally = (statuses: number[], status: number) => statuses.filter((s) => s === status).length;

it("applies a changed limit per address, also to concurrent requests", async () => {
  const { get, refresh } = await start();
  expect(await get()).toBe(200);
  await refresh(async () => new Map([[PER_IP, 3]]));
  const statuses = await Promise.all(Array.from({ length: 10 }, () => get()));
  expect([tally(statuses, 200), tally(statuses, 429)]).toEqual([3, 7]);
});

it("applies a changed limit per account, also to concurrent requests", async () => {
  const { get, refresh } = await start();
  await refresh(async () => new Map([[PER_ACCOUNT, 2]]));
  const statuses = await Promise.all(Array.from({ length: 6 }, () => get(SESSION)));
  expect([tally(statuses, 200), tally(statuses, 429)]).toEqual([2, 4]);
  await refresh(async () => new Map([[PER_ACCOUNT, 3]]));
  expect([await get(SESSION), await get(SESSION)]).toEqual([200, 429]);
});

it("still limits, and still answers, when the database fails or never answers", async () => {
  const { get, refresh } = await start();
  await refresh(async () => new Map([[PER_IP, 2]]));
  await refresh(async () => {
    throw new Error("synthetic");
  });
  expect(await get()).toBe(200);
  await refresh(() => new Promise(() => undefined));
  expect([await get(), await get()]).toEqual([200, 429]);
});
