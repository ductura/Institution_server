// ARH-S5g: the real entry point reads the stored limits and hands them to both
// limiters. The test starts server/server.ts in this process, as
// session-idle.integration.test.ts does; the reader is a fake that answers an
// invented limit of ten sign-in requests per address, so the eleventh is refused
// only if main() starts the reads and passes the live limits on. With
// DUCTURA_RATE_LIMIT_SETTINGS=off the same entry point never reads.
import { afterEach, expect, it, vi } from "vitest";

import type * as httpModule from "./http/index.ts";

const state = vi.hoisted(() => ({
  reads: 0,
  accountLimits: undefined as unknown,
  hooks: [] as string[],
}));
type Running = Awaited<ReturnType<typeof httpModule.startServer>>;
const started: Running[] = [];

vi.mock("./http/index.ts", async (importOriginal) => {
  const real = await importOriginal<typeof httpModule>();
  return {
    ...real,
    createDatabases: () => {
      const databases = real.createDatabases();
      const rateLimitSettings = async () => {
        state.reads += 1;
        return new Map([["network.rate_limit_login_per_ip", 10]]);
      };
      return { ...databases, rateLimitSettings };
    },
    createAccountRateLimiter: (...args: Parameters<typeof real.createAccountRateLimiter>) => {
      state.accountLimits = args[0];
      return real.createAccountRateLimiter(...args);
    },
    startServer: async (options: httpModule.StartOptions) => {
      const running = await real.startServer(options);
      started.push(running);
      return running;
    },
    installShutdown: (...args: Parameters<typeof real.installShutdown>) => {
      state.hooks = args[1].hooks.map((hook) => hook.name);
    },
    createMetricsSampling: (options: Parameters<typeof real.createMetricsSampling>[0]) => ({
      ...real.createMetricsSampling(options),
      start: () => undefined,
    }),
  };
});

const ENV = {
  APP_DATABASE_URL: "postgres://app:x@db.invalid:5432/ductura",
  APP_ORIGIN: "https://ductura.invalid",
  PORT: "0",
  HOST: "127.0.0.1",
};

async function boot(env: Record<string, string>) {
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  state.hooks = [];
  vi.resetModules();
  await import("./server.ts");
  await vi.waitFor(() => expect(state.hooks).not.toEqual([]), { timeout: 20_000 });
}

afterEach(async () => {
  for (const running of started) await running.close();
  started.length = 0;
  state.reads = 0;
  vi.unstubAllEnvs();
});

it("applies the stored limit and stops its reads at shutdown", async () => {
  await boot(ENV);
  expect(state.reads).toBe(1);
  const url = `http://127.0.0.1:${started[0]?.port}/api/v1/auth/login`;
  const get = async () => (await fetch(url, { redirect: "manual" })).status;
  for (let i = 0; i < 10; i += 1) expect(await get()).not.toBe(429);
  expect(await get()).toBe(429);
  expect(state.reads).toBe(1);
  expect((state.accountLimits as () => { login: unknown })().login).toMatchObject({ perIp: 10 });
  expect(state.hooks).toContain("rate_limits");
}, 30_000);

it("DUCTURA_RATE_LIMIT_SETTINGS=off keeps the server's own limits and reads nothing", async () => {
  await boot({ ...ENV, ["DUCTURA_RATE_LIMIT_SETTINGS"]: "off" });
  expect(state.reads).toBe(0);
  expect((state.accountLimits as () => { login: unknown })().login).toMatchObject({ perIp: 30 });
}, 30_000);
