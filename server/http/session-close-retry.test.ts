// SIG-ODJAVA-SRV: a sign-out whose close failed is closed again later. Timers,
// randomness and the log are injected; every token is invented.
import { describe, expect, it, vi } from "vitest";

import {
  CLOSE_RETRY_DELAYS_MS,
  CLOSE_RETRY_JITTER,
  createCloseRetry,
} from "./session-close-retry.ts";

const TOKEN = "r".repeat(43);
const OTHER = "s".repeat(43);
const down = () => Object.assign(new Error("down"), { code: "ECONNREFUSED" });

function harness(close: (token: string) => Promise<boolean>, extra = {}) {
  const timers: { fn: () => void; ms: number; unref: ReturnType<typeof vi.fn> }[] = [];
  const log = vi.fn();
  const retry = createCloseRetry({
    close,
    log,
    random: () => 0.5,
    setTimer: (fn, ms) => {
      const timer = { fn, ms, unref: vi.fn() };
      timers.push(timer);
      return timer;
    },
    ...extra,
  });
  // Runs the oldest timer and waits for its close to settle.
  const tick = async () => {
    timers.shift()!.fn();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { retry, timers, log, tick };
}

describe("createCloseRetry", () => {
  it("closes again after the first pause, then stops", async () => {
    const close = vi.fn(async () => true);
    const { retry, timers, log, tick } = harness(close);
    expect(retry.schedule(TOKEN)).toBe(true);
    expect(close).not.toHaveBeenCalled();
    expect(timers).toHaveLength(1);
    expect(timers[0]!.ms).toBe(CLOSE_RETRY_DELAYS_MS[0]);
    expect(timers[0]!.unref).toHaveBeenCalled();
    await tick();
    expect(close).toHaveBeenCalledExactlyOnceWith(TOKEN);
    expect(timers).toHaveLength(0);
    expect(retry.pending()).toBe(0);
    expect(log).toHaveBeenCalledWith("info", "session_close_retry_done", { attempt: 1 });
  });

  it("a session already closed or expired ends the retry as done", async () => {
    const close = vi.fn(async () => false);
    const { retry, timers, tick } = harness(close);
    retry.schedule(TOKEN);
    await tick();
    expect(timers).toHaveLength(0);
    expect(retry.pending()).toBe(0);
  });

  it("waits longer after each failure and gives up with an error event", async () => {
    const close = vi.fn(async () => {
      throw down();
    });
    const { retry, timers, log, tick } = harness(close);
    retry.schedule(TOKEN);
    const waits: number[] = [];
    while (timers.length > 0) {
      waits.push(timers[0]!.ms);
      await tick();
    }
    expect(waits).toEqual(CLOSE_RETRY_DELAYS_MS);
    expect(close).toHaveBeenCalledTimes(CLOSE_RETRY_DELAYS_MS.length);
    expect(retry.pending()).toBe(0);
    expect(log).toHaveBeenCalledWith("error", "session_close_abandoned", {
      attempts: CLOSE_RETRY_DELAYS_MS.length,
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain(TOKEN);
  });

  it("gives up within twelve hours, the life of the sign-out mark", () => {
    const longest = CLOSE_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0) * (1 + CLOSE_RETRY_JITTER);
    expect(longest).toBeLessThan(12 * 60 * 60 * 1000);
  });

  it("succeeds on a later attempt after failures", async () => {
    const close = vi
      .fn<(token: string) => Promise<boolean>>()
      .mockRejectedValueOnce(down())
      .mockRejectedValueOnce(down())
      .mockResolvedValueOnce(true);
    const { retry, timers, log, tick } = harness(close);
    retry.schedule(TOKEN);
    await tick();
    await tick();
    expect(timers[0]!.ms).toBe(CLOSE_RETRY_DELAYS_MS[2]);
    await tick();
    expect(close).toHaveBeenCalledTimes(3);
    expect(timers).toHaveLength(0);
    expect(log).toHaveBeenCalledWith("info", "session_close_retry_done", { attempt: 3 });
  });

  it("moves each pause by at most the jitter share", () => {
    for (const [random, factor] of [
      [0, 1 - CLOSE_RETRY_JITTER],
      [1, 1 + CLOSE_RETRY_JITTER],
    ] as const) {
      const { retry, timers } = harness(async () => true, { random: () => random });
      retry.schedule(TOKEN);
      expect(timers[0]!.ms).toBe(Math.round(CLOSE_RETRY_DELAYS_MS[0]! * factor));
    }
  });

  it.each([
    ["malformed", "nije-token"],
    ["too long", "a".repeat(44)],
    ["a tab", `${"f".repeat(21)}\t${"g".repeat(21)}`],
  ])("never keeps a %s token", (_n, value) => {
    const { retry, timers } = harness(async () => true);
    expect(retry.schedule(value)).toBe(false);
    expect(timers).toHaveLength(0);
    expect(retry.pending()).toBe(0);
  });

  it("keeps the same token once", () => {
    const { retry, timers } = harness(async () => true);
    expect(retry.schedule(TOKEN)).toBe(true);
    expect(retry.schedule(TOKEN)).toBe(false);
    expect(timers).toHaveLength(1);
    expect(retry.pending()).toBe(1);
  });

  it("a full queue drops the new token and says so, without the token", () => {
    const { retry, timers, log } = harness(async () => true, { maxPending: 1 });
    expect(retry.schedule(TOKEN)).toBe(true);
    expect(retry.schedule(OTHER)).toBe(false);
    expect(timers).toHaveLength(1);
    expect(log).toHaveBeenCalledWith("error", "session_close_retry_dropped", { pending: 1 });
    expect(JSON.stringify(log.mock.calls)).not.toContain(OTHER);
  });

  it("a timer that cannot be set never throws into the sign-out and keeps nothing", () => {
    const { retry, log } = harness(async () => true, {
      setTimer: () => {
        throw new Error("no timers");
      },
    });
    expect(retry.schedule(TOKEN)).toBe(false);
    expect(retry.pending()).toBe(0);
    expect(log).toHaveBeenCalledWith("error", "session_close_abandoned", { attempts: 0 });
  });
});
