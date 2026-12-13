// SRV-INFRA-METRIKE (Ductus#2064): the time series of the infrastructure
// view, kept in the memory of the server process. Every `intervalMs` one
// reading of the host (host-reading.ts) becomes one sample; the newest
// `capacity` samples stay, older ones are dropped. A process that restarts
// starts an empty series. The first sample is taken at start, so the view
// has current numbers at once; its processor share is null, since a share
// needs the sample before.
//
// The timer never keeps the process alive (unref); a round still reading
// when the next one is due skips that one; a reading that rejects or throws
// skips its round. stop() is final.
//
// SRV-INFRA-METRIKE-PROSIRENJE: each sample also carries the disk (total and
// used bytes) and the network as bytes per second since the sample before;
// like the processor share, the first sample's rates are null.
import type { CpuTicks, HostReading, NetworkBytes } from "./host-reading.ts";

/** One sample: the reading at `at` (ms since the epoch), with the derived numbers. */
export type HostSample = {
  readonly at: number;
  readonly cores: number | null;
  readonly coreLimit: number | null;
  readonly cpuBusyPercent: number | null;
  readonly load1: number | null;
  readonly load5: number | null;
  readonly load15: number | null;
  readonly memoryTotalBytes: number | null;
  readonly memoryAvailableBytes: number | null;
  readonly memoryLimitBytes: number | null;
  /** The container's memory in use when it has a cgroup, else the host's total less available. */
  readonly memoryUsedBytes: number | null;
  readonly uptimeSeconds: number | null;
  readonly residentBytes: number | null;
  readonly diskTotalBytes: number | null;
  readonly diskUsedBytes: number | null;
  readonly networkReceivedBytesPerSecond: number | null;
  readonly networkSentBytesPerSecond: number | null;
};

export type HostSamplerOptions = {
  readonly read: () => Promise<HostReading>;
  readonly intervalMs: number;
  readonly capacity: number;
  /** The wall clock of `at`; Date.now by default. */
  readonly now?: () => number;
};

export type HostSampler = {
  readonly intervalMs: number;
  /** Takes the first sample now and one every intervalMs after; a second call does nothing. */
  start(): void;
  /** Stops the timer for good; a round in progress still lands. */
  stop(): void;
  /** Takes one sample now (the timer's round); resolves when it landed or was skipped. */
  sampleNow(): Promise<void>;
  /** The newest sample, or null before the first. */
  latest(): HostSample | null;
  /** The samples with `at` at or after `fromMs`, oldest first. */
  since(fromMs: number): HostSample[];
};

const MAX_TIMER_MS = 2 ** 31 - 1;

/** Busy share between two readings, 0 to 100 with two decimals; null without a difference. */
export function busyPercent(before: CpuTicks | null, after: CpuTicks | null): number | null {
  if (before === null || after === null) return null;
  const total = after.total - before.total;
  const busy = after.busy - before.busy;
  if (!(total > 0) || busy < 0 || busy > total) return null;
  return Math.round((busy / total) * 10_000) / 100;
}

/**
 * Whole bytes per second between two counters `ms` apart; null without a
 * counter, without time between them, or when the counter went back (an
 * interface reset or gone).
 */
export function bytesPerSecond(
  before: number | null,
  after: number | null,
  ms: number,
): number | null {
  if (before === null || after === null || !(ms > 0)) return null;
  const bytes = after - before;
  if (!(bytes >= 0)) return null;
  const rate = Math.round((bytes * 1000) / ms);
  return Number.isSafeInteger(rate) ? rate : null;
}

function usedMemory(reading: HostReading): number | null {
  if (reading.memoryCurrentBytes !== null) return reading.memoryCurrentBytes;
  const { memoryTotalBytes: total, memoryAvailableBytes: available } = reading;
  return total !== null && available !== null && available <= total ? total - available : null;
}

export function createHostSampler(options: HostSamplerOptions): HostSampler {
  const { read, intervalMs, capacity } = options;
  if (typeof read !== "function") throw new RangeError("read must be a function");
  if (!Number.isInteger(intervalMs) || intervalMs < 1 || intervalMs > MAX_TIMER_MS) {
    throw new RangeError("intervalMs must be an integer from 1 to 2^31 - 1");
  }
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100_000) {
    throw new RangeError("capacity must be an integer from 1 to 100000");
  }
  const now = options.now ?? (() => Date.now());
  const samples: HostSample[] = [];
  let ticks: CpuTicks | null = null;
  let network: { readonly at: number; readonly bytes: NetworkBytes | null } | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let running: Promise<void> | undefined;
  let stopped = false;

  async function round(): Promise<void> {
    let reading: HostReading;
    try {
      reading = await read();
    } catch {
      return;
    }
    const at = now();
    const cpuBusyPercent = busyPercent(ticks, reading.cpuTicks);
    ticks = reading.cpuTicks;
    const before = network;
    const span = before === null ? 0 : at - before.at;
    network = { at, bytes: reading.networkBytes };
    samples.push({
      at,
      cores: reading.cores,
      coreLimit: reading.coreLimit,
      cpuBusyPercent,
      load1: reading.load1,
      load5: reading.load5,
      load15: reading.load15,
      memoryTotalBytes: reading.memoryTotalBytes,
      memoryAvailableBytes: reading.memoryAvailableBytes,
      memoryLimitBytes: reading.memoryLimitBytes,
      memoryUsedBytes: usedMemory(reading),
      uptimeSeconds: reading.uptimeSeconds,
      residentBytes: reading.residentBytes,
      diskTotalBytes: reading.diskTotalBytes,
      diskUsedBytes: reading.diskUsedBytes,
      networkReceivedBytesPerSecond: bytesPerSecond(
        before?.bytes?.received ?? null,
        reading.networkBytes?.received ?? null,
        span,
      ),
      networkSentBytesPerSecond: bytesPerSecond(
        before?.bytes?.sent ?? null,
        reading.networkBytes?.sent ?? null,
        span,
      ),
    });
    if (samples.length > capacity) samples.splice(0, samples.length - capacity);
  }

  function sampleNow(): Promise<void> {
    if (running !== undefined) return running;
    running = round().finally(() => {
      running = undefined;
    });
    return running;
  }

  return {
    intervalMs,
    start() {
      if (timer !== undefined || stopped) return;
      void sampleNow();
      timer = setInterval(() => void sampleNow(), intervalMs);
      timer.unref();
    },
    stop() {
      stopped = true;
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    },
    sampleNow,
    latest: () => samples.at(-1) ?? null,
    since: (fromMs) => samples.filter((sample) => sample.at >= fromMs),
  };
}
