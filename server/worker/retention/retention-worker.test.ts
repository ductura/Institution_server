// PIL-PRIJAVA-PROBLEMA-SRV: the runner of the retention jobs over scripted
// jobs and a manual clock. No row, text or person here is real.
import { describe, expect, it, vi } from "vitest";

import type { LogLevel } from "../../log/index.ts";

import {
  createRetentionWorker,
  RETENTION_FAILED_EVENT,
  RETENTION_NOT_CONFIGURED_EVENT,
  RETENTION_RUN_EVENT,
  RETENTION_STALLED_EVENT,
  retentionSlot,
  type RetentionJob,
  type RetentionTimers,
} from "./retention-worker.ts";

const DAY = 86_400_000;
const NOW = new Date("2026-12-11T15:30:00.000Z");
const MIDNIGHT = "2026-12-11T00:00:00.000Z";

type Line = { level: LogLevel; event: string; fields: Record<string, unknown> | undefined };

function job(overrides: Partial<RetentionJob> = {}): RetentionJob {
  return {
    name: "purge_problem_reports",
    mode: "execute",
    everyMs: DAY,
    candidates: vi.fn(async () => 7),
    execute: vi.fn(async () => 3),
    ...overrides,
  };
}

function build(jobs: RetentionJob[], extra: { now?: () => Date; notConfigured?: string[] } = {}) {
  const lines: Line[] = [];
  const worker = createRetentionWorker({
    jobs,
    log: (level, event, fields) => lines.push({ level, event, fields }),
    now: extra.now ?? (() => NOW),
    notConfigured: extra.notConfigured ?? [],
    stallAfter: 2,
  });
  return { worker, lines };
}

describe("retentionSlot", () => {
  it("is midnight UTC for a daily job", () => {
    expect(retentionSlot(NOW, DAY).toISOString()).toBe(MIDNIGHT);
  });
});

describe("createRetentionWorker", () => {
  it("runs an execute job for its slot, logs the count only and does not run the slot again", async () => {
    const purge = job();
    const { worker, lines } = build([purge]);
    expect(await worker.runPass()).toEqual([
      { job: "purge_problem_reports", mode: "execute", slot: MIDNIGHT, count: 3, code: null },
    ]);
    expect(purge.execute).toHaveBeenCalledTimes(1);
    expect((purge.execute as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toEqual(
      new Date(MIDNIGHT),
    );
    expect(purge.candidates).not.toHaveBeenCalled();
    expect(lines).toEqual([
      {
        level: "info",
        event: RETENTION_RUN_EVENT,
        fields: { job: "purge_problem_reports", mode: "execute", slot: MIDNIGHT, count: 3 },
      },
    ]);
    expect(await worker.runPass()).toEqual([]);
    expect(purge.execute).toHaveBeenCalledTimes(1);
  });

  it("runs the next slot on the next day", async () => {
    let now = NOW;
    const purge = job();
    const { worker } = build([purge], { now: () => now });
    await worker.runPass();
    now = new Date(NOW.getTime() + DAY);
    const runs = await worker.runPass();
    expect(runs?.[0]?.slot).toBe("2026-12-12T00:00:00.000Z");
    expect(purge.execute).toHaveBeenCalledTimes(2);
  });

  it("only counts a job that is not an execute job", async () => {
    const dry = job({ mode: "dry-run" });
    const { worker } = build([dry]);
    expect((await worker.runPass())?.[0]).toMatchObject({ mode: "dry-run", count: 7 });
    expect(dry.execute).not.toHaveBeenCalled();
  });

  it("logs a closed code for a failure, tries again on the next wake and raises the stall", async () => {
    const failing = job({
      execute: vi.fn(async () => {
        throw Object.assign(new Error("synthetic database text"), { code: "purge_unavailable" });
      }),
    });
    const { worker, lines } = build([failing]);
    await worker.runPass();
    await worker.runPass();
    expect(failing.execute).toHaveBeenCalledTimes(2);
    expect(lines.map((l) => [l.level, l.event])).toEqual([
      ["warn", RETENTION_FAILED_EVENT],
      ["warn", RETENTION_FAILED_EVENT],
      ["error", RETENTION_STALLED_EVENT],
    ]);
    expect(lines[0]?.fields).toMatchObject({ code: "purge_unavailable" });
    expect(JSON.stringify(lines)).not.toContain("synthetic database text");
  });

  it("turns an unknown throw or an odd answer into a closed code", async () => {
    const odd = job({ execute: vi.fn(async () => -1) });
    const threw = job({
      name: "other_job",
      execute: vi.fn(async () => {
        throw new Error("Tekst Baze S Razmacima");
      }),
    });
    const { worker } = build([odd, threw]);
    const runs = await worker.runPass();
    expect(runs?.map((run) => run.code)).toEqual(["invalid_count", "job_threw"]);
  });

  it("refuses a bad job, a duplicate job and a missing log", () => {
    expect(() => build([job({ name: "Ime S Razmakom" })])).toThrow(TypeError);
    expect(() => build([job({ everyMs: 1 })])).toThrow(TypeError);
    expect(() => build([job(), job()])).toThrow(TypeError);
    expect(() => createRetentionWorker({ jobs: [], log: undefined as never })).toThrow(TypeError);
  });

  it("names the jobs it cannot run once on start and runs none", async () => {
    const { worker, lines } = build([], { notConfigured: ["purge_problem_reports"] });
    const timers: RetentionTimers = { setTimeout: vi.fn(() => 1), clearTimeout: vi.fn() };
    const withTimers = createRetentionWorker({
      jobs: [],
      notConfigured: ["purge_problem_reports"],
      log: (level, event, fields) => lines.push({ level, event, fields }),
      timers,
    });
    withTimers.start();
    withTimers.start();
    expect(lines).toEqual([
      {
        level: "warn",
        event: RETENTION_NOT_CONFIGURED_EVENT,
        fields: { jobs: ["purge_problem_reports"] },
      },
    ]);
    expect(await worker.runPass()).toEqual([]);
    await withTimers.stop();
    expect(timers.clearTimeout).toHaveBeenCalled();
  });

  it("start runs a pass at once; stop aborts the job's signal and no pass runs after it", async () => {
    let signal: AbortSignal | undefined;
    const purge = job({
      execute: vi.fn(async (_slot: Date, given: AbortSignal) => {
        signal = given;
        return 1;
      }),
    });
    let fire: (() => void) | undefined;
    const lines: Line[] = [];
    const worker = createRetentionWorker({
      jobs: [purge],
      log: (level, event, fields) => lines.push({ level, event, fields }),
      now: () => NOW,
      timers: {
        setTimeout: (run) => {
          fire = run;
          return 1;
        },
        clearTimeout: () => undefined,
      },
    });
    worker.start();
    fire?.();
    await vi.waitFor(() => expect(purge.execute).toHaveBeenCalledTimes(1));
    await worker.stop();
    expect(signal?.aborted).toBe(true);
    expect(await worker.runPass()).toBeNull();
  });
});

describe("eventPrefix (SRV-DNEVNIK-WORKER-PRAVA)", () => {
  it("names the four events with another runner's prefix, and refuses a prefix outside worker.*", async () => {
    const lines: Line[] = [];
    const worker = createRetentionWorker({
      jobs: [job({ execute: vi.fn(async () => 1) })],
      log: (level, event, fields) => lines.push({ level, event, fields }),
      now: () => NOW,
      notConfigured: ["purge_problem_reports"],
      eventPrefix: "worker.nightly_chain_check",
    });
    await worker.runPass();
    expect(lines.map((line) => line.event)).toEqual(["worker.nightly_chain_check.run"]);
    worker.start();
    await worker.stop();
    expect(lines.map((line) => line.event)).toContain("worker.nightly_chain_check.not_configured");
    for (const eventPrefix of ["evidence.x", "worker.", "worker.X", "worker.a.b"])
      expect(() => createRetentionWorker({ jobs: [], log: () => undefined, eventPrefix })).toThrow(
        "invalid eventPrefix",
      );
  });
});
