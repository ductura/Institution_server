import { describe, expect, it, vi } from "vitest";

import {
  CHAIN_CHECK_ALARM_EVENT,
  CHAIN_CHECK_PASS_EVENT,
  CHAIN_CHECK_STALLED_EVENT,
  CHAIN_CHECK_UNAVAILABLE_EVENT,
  chainCheckSlot,
  createChainCheckWorker,
  type EvidenceChainCheckPort,
  type LogsChainCheckPort,
} from "./index.ts";

const NOON = new Date("2026-12-04T12:34:56.789Z");
const MIDNIGHT = "2026-12-04T00:00:00.000Z";

const evidenceOk = (problems = 0): EvidenceChainCheckPort => ({
  record: vi.fn(async () => ({ status: "checked" as const, problems })),
});
const logsOk = (chain = 0, separation = 0): LogsChainCheckPort => ({
  check: vi.fn(async () => ({ status: "checked" as const, chain, separation })),
});

function build(evidence: EvidenceChainCheckPort, logs: LogsChainCheckPort | null, at = NOON) {
  const log = vi.fn();
  const clock = { at };
  const worker = createChainCheckWorker({ evidence, logs, log, now: () => clock.at });
  return { worker, log, clock };
}

describe("chainCheckSlot", () => {
  it("is midnight UTC of the day", () => {
    expect(chainCheckSlot(NOON).toISOString()).toBe(MIDNIGHT);
    expect(chainCheckSlot(new Date(MIDNIGHT)).toISOString()).toBe(MIDNIGHT);
  });
});

describe("createChainCheckWorker", () => {
  it("checks the slot of the day and logs a pass when every count is zero", async () => {
    const evidence = evidenceOk();
    const { worker, log } = build(evidence, logsOk());
    const summary = await worker.runPass();
    expect(evidence.record).toHaveBeenCalledWith(new Date(MIDNIGHT));
    expect(summary).toEqual({
      slot: MIDNIGHT,
      evidence: 0,
      logChain: 0,
      logSeparation: 0,
      logsConfigured: true,
    });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("info", CHAIN_CHECK_PASS_EVENT, summary);
  });

  it("raises the alarm at level error for a broken evidence chain", async () => {
    const { worker, log } = build(evidenceOk(3), logsOk());
    await worker.runPass();
    expect(log).toHaveBeenCalledWith(
      "error",
      CHAIN_CHECK_ALARM_EVENT,
      expect.objectContaining({ evidence: 3 }),
    );
    expect(log.mock.calls.some(([, event]) => event === CHAIN_CHECK_PASS_EVENT)).toBe(false);
  });

  it("raises the alarm for a broken log chain or a logs owner reachable by a process", async () => {
    for (const logs of [logsOk(1, 0), logsOk(0, 2)]) {
      const { worker, log } = build(evidenceOk(), logs);
      await worker.runPass();
      expect(log.mock.calls[0]?.[0]).toBe("error");
      expect(log.mock.calls[0]?.[1]).toBe(CHAIN_CHECK_ALARM_EVENT);
    }
  });

  it("checks a slot once: the next wake of the same day asks nothing", async () => {
    const evidence = evidenceOk();
    const logs = logsOk();
    const { worker, clock } = build(evidence, logs);
    await worker.runPass();
    clock.at = new Date("2026-12-04T23:59:59.999Z");
    expect(await worker.runPass()).toBeNull();
    expect(evidence.record).toHaveBeenCalledTimes(1);
    clock.at = new Date("2026-12-05T00:00:00.000Z");
    await worker.runPass();
    expect(evidence.record).toHaveBeenCalledTimes(2);
    expect(logs.check).toHaveBeenCalledTimes(2);
  });

  it("asks again on the next wake when a database did not answer, and says so", async () => {
    const evidence: EvidenceChainCheckPort = {
      record: vi
        .fn()
        .mockResolvedValueOnce({ status: "unavailable", reason: "database_error" })
        .mockResolvedValueOnce({ status: "checked", problems: 0 }),
    };
    const { worker, log } = build(evidence, null);
    const first = await worker.runPass();
    expect(first?.evidence).toBeNull();
    expect(log).toHaveBeenCalledWith("warn", CHAIN_CHECK_UNAVAILABLE_EVENT, first);
    await worker.runPass();
    expect(evidence.record).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenLastCalledWith(
      "info",
      CHAIN_CHECK_PASS_EVENT,
      expect.objectContaining({ evidence: 0 }),
    );
  });

  it("treats a port that throws or answers a bad count as not answered", async () => {
    const evidence: EvidenceChainCheckPort = { record: vi.fn().mockRejectedValue(new Error("x")) };
    const logs: LogsChainCheckPort = {
      check: vi.fn(async () => ({ status: "checked" as const, chain: -1, separation: 0.5 })),
    };
    const { worker, log } = build(evidence, logs);
    const summary = await worker.runPass();
    expect(summary).toMatchObject({ evidence: null, logChain: null, logSeparation: null });
    expect(log).toHaveBeenCalledWith("warn", CHAIN_CHECK_UNAVAILABLE_EVENT, summary);
  });

  it("still raises the alarm when one check is broken and another did not answer", async () => {
    const logs: LogsChainCheckPort = {
      check: vi.fn(async () => ({ status: "unavailable" as const, reason: "database_error" })),
    };
    const { worker, log } = build(evidenceOk(1), logs);
    await worker.runPass();
    const events = log.mock.calls.map(([level, event]) => `${level} ${event}`);
    expect(events).toEqual([
      `error ${CHAIN_CHECK_ALARM_EVENT}`,
      `warn ${CHAIN_CHECK_UNAVAILABLE_EVENT}`,
    ]);
  });

  it("without the logs reader checks the main database only", async () => {
    const { worker, log } = build(evidenceOk(), null);
    const summary = await worker.runPass();
    expect(summary).toMatchObject({ logsConfigured: false, logChain: null, logSeparation: null });
    expect(log).toHaveBeenCalledWith("info", CHAIN_CHECK_PASS_EVENT, summary);
  });

  it("logs counts only", async () => {
    const { worker, log } = build(evidenceOk(2), logsOk(1, 1));
    await worker.runPass();
    const fields = log.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(Object.keys(fields).sort()).toEqual(
      ["evidence", "logChain", "logSeparation", "logsConfigured", "slot"].sort(),
    );
  });

  it("refuses missing ports and an interval out of range", () => {
    const log = vi.fn();
    expect(() => createChainCheckWorker({ evidence: undefined as never, logs: null, log })).toThrow(
      TypeError,
    );
    expect(() =>
      createChainCheckWorker({ evidence: evidenceOk(), logs: {} as never, log }),
    ).toThrow(TypeError);
    for (const intervalMs of [0, 1.5, 6 * 3_600_000 + 1]) {
      expect(() =>
        createChainCheckWorker({ evidence: evidenceOk(), logs: null, log, intervalMs }),
      ).toThrow(RangeError);
    }
  });

  it("starts a pass now, wakes every interval and stops", async () => {
    const pending: Array<() => void> = [];
    const timers = {
      setTimeout: vi.fn((run: () => void) => {
        pending.push(run);
        return pending.length;
      }),
      clearTimeout: vi.fn(),
    };
    const evidence = evidenceOk();
    const worker = createChainCheckWorker({
      evidence,
      logs: null,
      log: vi.fn(),
      now: () => NOON,
      timers,
      intervalMs: 1000,
    });
    worker.start();
    expect(timers.setTimeout).toHaveBeenLastCalledWith(expect.any(Function), 0);
    pending.shift()!();
    await vi.waitFor(() => expect(timers.setTimeout).toHaveBeenCalledTimes(2));
    expect(timers.setTimeout).toHaveBeenLastCalledWith(expect.any(Function), 1000);
    expect(evidence.record).toHaveBeenCalledTimes(1);
    await worker.stop();
    expect(timers.clearTimeout).toHaveBeenCalled();
    expect(await worker.runPass()).toBeNull();
  });
});

describe("createChainCheckWorker, a check that keeps not answering", () => {
  it("escalates to the stalled alarm after stallAfter wakes in a row, and again after the next", async () => {
    const evidence: EvidenceChainCheckPort = {
      record: vi.fn(async () => ({ status: "unavailable" as const, reason: "database_error" })),
    };
    const log = vi.fn();
    const worker = createChainCheckWorker({
      evidence,
      logs: null,
      log,
      now: () => NOON,
      stallAfter: 3,
    });
    const stalled = () => log.mock.calls.filter(([, event]) => event === CHAIN_CHECK_STALLED_EVENT);
    await worker.runPass();
    await worker.runPass();
    expect(stalled()).toHaveLength(0);
    await worker.runPass();
    expect(stalled()).toEqual([
      ["error", CHAIN_CHECK_STALLED_EVENT, expect.objectContaining({ unanswered: 3 })],
    ]);
    for (let i = 0; i < 3; i += 1) await worker.runPass();
    expect(stalled()).toHaveLength(2);
  });

  it("starts counting again after an answer", async () => {
    const record = vi
      .fn()
      .mockResolvedValueOnce({ status: "unavailable", reason: "database_error" })
      .mockResolvedValueOnce({ status: "unavailable", reason: "database_error" })
      .mockResolvedValueOnce({ status: "checked", problems: 0 })
      .mockResolvedValue({ status: "unavailable", reason: "database_error" });
    const log = vi.fn();
    const clock = { at: NOON };
    const worker = createChainCheckWorker({
      evidence: { record },
      logs: null,
      log,
      now: () => clock.at,
      stallAfter: 3,
    });
    await worker.runPass();
    await worker.runPass();
    await worker.runPass();
    clock.at = new Date("2026-12-05T01:00:00.000Z");
    await worker.runPass();
    await worker.runPass();
    expect(log.mock.calls.some(([, event]) => event === CHAIN_CHECK_STALLED_EVENT)).toBe(false);
  });

  it("refuses a stallAfter out of range", () => {
    for (const stallAfter of [0, 2.5, 1001]) {
      expect(() =>
        createChainCheckWorker({ evidence: evidenceOk(), logs: null, log: vi.fn(), stallAfter }),
      ).toThrow(RangeError);
    }
  });
});
