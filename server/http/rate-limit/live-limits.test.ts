// ARH-S5g: which limit applies, and what a failing database does to it. Values
// are invented; the reads run on fake timers.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readRateLimitConfig } from "./config.ts";
import { createLiveRateLimits, RATE_LIMIT_REFRESH_MS } from "./live-limits.ts";

const KEY = "network.rate_limit_default_per_ip";
const VARIABLE = "DUCTURA_RATE_LIMIT_DEFAULT_PER_IP";
const DEFAULT = readRateLimitConfig({}).limits.default.perIp;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function setup(env: NodeJS.ProcessEnv = {}) {
  const log = vi.fn();
  const live = createLiveRateLimits(env, readRateLimitConfig(env).limits, log);
  const read = vi.fn(async (): Promise<ReadonlyMap<string, unknown>> => new Map());
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const next = () => vi.advanceTimersByTimeAsync(RATE_LIMIT_REFRESH_MS);
  return { live, read, log, settle, next, perIp: () => live.current().default.perIp };
}

const stored = (value: unknown) => async () => new Map([[KEY, value]]);

describe("precedence", () => {
  it.each([
    ["the setting alone", undefined, 1000, 1000],
    ["the lowest setting", undefined, 750, 750],
    ["a setting above the default", undefined, DEFAULT + 1, DEFAULT + 1],
    ["a setting below the variable", "2000", 1000, 1000],
    ["a setting above the variable", "2000", 2500, 2000],
    ["a variable below every setting", "1", 1000, 1],
  ])("%s", async (_name, variable, value, expected) => {
    const { live, read, settle, perIp } = setup(
      variable === undefined ? {} : { [VARIABLE]: variable },
    );
    read.mockImplementation(stored(value));
    live.start(read);
    await settle();
    expect(perIp()).toBe(expected);
  });

  it("without a setting, the variable or the default", async () => {
    for (const [env, expected] of [
      [{}, DEFAULT],
      [{ [VARIABLE]: "50" }, 50],
      [{ [VARIABLE]: "1" }, 1],
    ] as const) {
      const { live, read, settle, perIp } = setup(env);
      live.start(read);
      await settle();
      expect(perIp()).toBe(expected);
    }
  });

  it("returns to the default when the setting is removed, within one refresh", async () => {
    const { live, read, settle, next, perIp } = setup();
    read.mockImplementation(stored(1000));
    live.start(read);
    await settle();
    read.mockImplementation(async () => new Map());
    expect(perIp()).toBe(1000);
    await next();
    expect(perIp()).toBe(DEFAULT);
  });
});

describe("invalid settings", () => {
  it.each([0, -1, 1, 749, 100_001, 1.5, "7", null, true, {}])("ignores %j", async (value) => {
    const { live, read, log, settle, next, perIp } = setup();
    read.mockImplementation(stored(value));
    live.start(read);
    await settle();
    await next();
    expect(perIp()).toBe(DEFAULT);
    // Once, with the key and nothing of the value.
    expect(log.mock.calls).toEqual([["warn", "rate_limit.setting_ignored", { key: KEY }]]);
  });

  it("does not hold back the other keys", async () => {
    const { live, read, settle } = setup();
    read.mockImplementation(
      async () =>
        new Map<string, unknown>([
          [KEY, 0],
          ["network.rate_limit_login_per_ip", 12],
          // Login counts no accounts, so this is not a key of the limiter.
          ["network.rate_limit_login_per_account", 12],
        ]),
    );
    live.start(read);
    await settle();
    expect(live.current().login).toEqual({ perIp: 12, perAccount: null });
  });
});

describe("a database that fails or does not answer", () => {
  it("retries a single failed read without a line in the log", async () => {
    const { live, read, log, settle, next, perIp } = setup();
    read.mockRejectedValueOnce(new Error("synthetic")).mockImplementation(stored(1000));
    live.start(read);
    await settle();
    await next();
    expect(perIp()).toBe(1000);
    expect(log).not.toHaveBeenCalled();
  });

  it("keeps the last known limits and logs the failure and the recovery once", async () => {
    const { live, read, log, settle, next, perIp } = setup();
    read.mockImplementation(stored(1000));
    live.start(read);
    await settle();
    read.mockRejectedValue(new Error("postgres://invented-canary@db.invalid"));
    await next();
    await next();
    expect(perIp()).toBe(1000);
    read.mockImplementation(stored(1001));
    await next();
    expect(perIp()).toBe(1001);
    expect(log.mock.calls).toEqual([
      ["warn", "rate_limit.settings_unavailable"],
      ["info", "rate_limit.settings_restored"],
    ]);
  });

  it("keeps the variable or the default when the first read fails", async () => {
    const { live, read, settle, perIp } = setup({ [VARIABLE]: "50" });
    read.mockRejectedValue(new Error("synthetic"));
    live.start(read);
    expect(perIp()).toBe(50);
    await settle();
    expect(perIp()).toBe(50);
  });

  it("never starts a second read while one hangs, and ignores its answer after stop", async () => {
    const { live, read, next, perIp } = setup();
    let answer: (values: ReadonlyMap<string, unknown>) => void = () => undefined;
    read.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    live.start(read);
    await next();
    await next();
    expect(read).toHaveBeenCalledTimes(1);
    expect(perIp()).toBe(DEFAULT);
    live.stop();
    answer(new Map([[KEY, 1000]]));
    await next();
    expect(perIp()).toBe(DEFAULT);
    expect(read).toHaveBeenCalledTimes(1);
  });
});

it("reads in the background only, and gives the same object until a limit changes", async () => {
  const { live, read, settle, next } = setup();
  read.mockImplementation(stored(1000));
  live.start(read);
  await settle();
  const first = live.current();
  for (let i = 0; i < 100; i += 1) live.current();
  expect(read).toHaveBeenCalledTimes(1);
  await next();
  expect(read).toHaveBeenCalledTimes(2);
  expect(live.current()).toBe(first);
});
