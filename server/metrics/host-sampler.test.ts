import { afterEach, describe, expect, it, vi } from "vitest";

import type { HostReading } from "./host-reading.ts";
import { busyPercent, createHostSampler } from "./host-sampler.ts";

// SRV-INFRA-METRIKE: the in-memory series of the infrastructure view, over
// fake readings and a fake clock; all numbers invented.
function reading(over: Partial<HostReading> = {}): HostReading {
  return {
    cores: 2,
    coreLimit: null,
    cpuTicks: null,
    load1: 0.1,
    load5: 0.2,
    load15: 0.3,
    memoryTotalBytes: 1000,
    memoryAvailableBytes: 400,
    memoryLimitBytes: null,
    memoryCurrentBytes: null,
    uptimeSeconds: 5,
    residentBytes: 50,
    ...over,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the busy share", () => {
  it("is the busy part of the ticks between two readings", () => {
    expect(busyPercent({ busy: 100, total: 1000 }, { busy: 150, total: 1200 })).toBe(25);
    expect(busyPercent({ busy: 0, total: 0 }, { busy: 1, total: 3 })).toBe(33.33);
  });

  it("is null without a reading before, without a difference or with a counter that went back", () => {
    expect(busyPercent(null, { busy: 1, total: 2 })).toBeNull();
    expect(busyPercent({ busy: 1, total: 2 }, { busy: 1, total: 2 })).toBeNull();
    expect(busyPercent({ busy: 5, total: 10 }, { busy: 4, total: 20 })).toBeNull();
    expect(busyPercent({ busy: 5, total: 10 }, { busy: 30, total: 20 })).toBeNull();
  });
});

describe("the host sampler", () => {
  it("keeps the newest samples up to its capacity, oldest first", async () => {
    let clock = 0;
    let ticks = 0;
    const sampler = createHostSampler({
      read: async () => {
        ticks += 1;
        return reading({ cpuTicks: { busy: ticks * 10, total: ticks * 100 } });
      },
      intervalMs: 1000,
      capacity: 3,
      now: () => clock,
    });
    expect(sampler.latest()).toBeNull();
    for (clock = 1; clock <= 5; clock += 1) await sampler.sampleNow();
    expect(sampler.since(0).map((sample) => sample.at)).toEqual([3, 4, 5]);
    expect(sampler.since(4).map((sample) => sample.at)).toEqual([4, 5]);
    expect(sampler.latest()?.cpuBusyPercent).toBe(10);
  });

  it("the first sample has no busy share; memory used is total less available without a cgroup", async () => {
    const sampler = createHostSampler({
      read: async () => reading({ cpuTicks: { busy: 1, total: 2 } }),
      intervalMs: 1000,
      capacity: 10,
    });
    await sampler.sampleNow();
    expect(sampler.latest()).toMatchObject({ cpuBusyPercent: null, memoryUsedBytes: 600 });
  });

  it("memory used is the cgroup's when it has one", async () => {
    const sampler = createHostSampler({
      read: async () => reading({ memoryCurrentBytes: 77, memoryLimitBytes: 100 }),
      intervalMs: 1000,
      capacity: 10,
    });
    await sampler.sampleNow();
    expect(sampler.latest()).toMatchObject({ memoryUsedBytes: 77, memoryLimitBytes: 100 });
  });

  it("a reading that rejects skips its round", async () => {
    const sampler = createHostSampler({
      read: async () => {
        throw new Error("no /proc");
      },
      intervalMs: 1000,
      capacity: 10,
    });
    await expect(sampler.sampleNow()).resolves.toBeUndefined();
    expect(sampler.latest()).toBeNull();
  });

  it("a round still reading is not doubled", async () => {
    let calls = 0;
    let release: (value: HostReading) => void = () => undefined;
    const sampler = createHostSampler({
      read: () => {
        calls += 1;
        return new Promise<HostReading>((resolve) => {
          release = resolve;
        });
      },
      intervalMs: 1000,
      capacity: 10,
    });
    const first = sampler.sampleNow();
    const second = sampler.sampleNow();
    expect(calls).toBe(1);
    release(reading());
    await Promise.all([first, second]);
    expect(sampler.since(0)).toHaveLength(1);
  });

  it("samples at start and on every interval until stopped", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const sampler = createHostSampler({
      read: async () => {
        calls += 1;
        return reading();
      },
      intervalMs: 1000,
      capacity: 10,
    });
    sampler.start();
    sampler.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(calls).toBe(4);
    sampler.stop();
    await vi.advanceTimersByTimeAsync(3000);
    expect(calls).toBe(4);
    sampler.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(calls).toBe(4);
  });

  it.each([
    [{ intervalMs: 0, capacity: 1 }],
    [{ intervalMs: 2 ** 31, capacity: 1 }],
    [{ intervalMs: 1000, capacity: 0 }],
    [{ intervalMs: 1.5, capacity: 1 }],
  ])("refuses the options %o", (options) => {
    expect(() => createHostSampler({ read: async () => reading(), ...options })).toThrow(
      RangeError,
    );
  });
});
