import { describe, expect, it } from "vitest";

import type { PushDelivery, PushOutcome, PushQueue } from "../../database/index.ts";

import {
  createPushWorker,
  PUSH_FAILED_EVENT,
  PUSH_NOT_CONFIGURED_EVENT,
  PUSH_RUN_EVENT,
  type PushDeliver,
} from "./index.ts";

function delivery(n: number): PushDelivery {
  return {
    deliveryId: `00000000-0000-4000-8000-00000000000${n}`,
    endpoint: `https://fcm.googleapis.com/fcm/send/demo-${n}`,
    p256dh: `B${"A".repeat(86)}`,
    auth: "A".repeat(22),
    category: "mentor_comment",
    notificationId: `11111111-1111-4111-8111-11111111111${n}`,
    attempts: 1,
  };
}

function fakeQueue(rows: PushDelivery[], reminders = 0) {
  const recorded: [string, PushOutcome][] = [];
  const calls: string[] = [];
  const queue: PushQueue = {
    async deadlineReminders() {
      calls.push("reminders");
      return reminders;
    },
    async claim(limit) {
      calls.push(`claim:${limit}`);
      return rows.splice(0, limit);
    },
    async record(id, outcome) {
      calls.push("record");
      recorded.push([id, outcome]);
      return true;
    },
  };
  return { queue, recorded, calls };
}

type Logged = { level: string; event: string; fields?: Record<string, unknown> | undefined };
const logger = () => {
  const lines: Logged[] = [];
  const log = (level: string, event: string, fields?: Record<string, unknown>) => {
    lines.push({ level, event, fields });
  };
  return { lines, log };
};

/** A deliver that answers the scripted outcomes in order and remembers what it was given. */
function scripted(outcomes: (PushOutcome | Error)[]) {
  const given: PushDelivery[] = [];
  const deliver: PushDeliver = async (row) => {
    given.push(row);
    const next = outcomes.shift();
    if (next instanceof Error) throw next;
    return next ?? "sent";
  };
  return { deliver, given };
}

describe("push worker while off", () => {
  it("never reads the queue and says once that it is not configured", async () => {
    const { queue, calls } = fakeQueue([delivery(1)]);
    const { lines, log } = logger();
    const worker = createPushWorker({ queue, deliver: null, log });
    expect(worker.enabled).toBe(false);
    worker.start();
    worker.start();
    expect(await worker.runPass()).toBeNull();
    await worker.stop();
    expect(calls).toEqual([]);
    expect(lines).toEqual([{ level: "info", event: PUSH_NOT_CONFIGURED_EVENT, fields: {} }]);
  });
});

describe("push worker pass", () => {
  it("makes the reminders, claims a batch, pushes each and records its outcome", async () => {
    const rows = [1, 2, 3, 4, 5].map(delivery);
    const { queue, recorded, calls } = fakeQueue([...rows], 2);
    const { deliver, given } = scripted(["sent", "gone", "retry", new Error("socket"), "failed"]);
    const { lines, log } = logger();
    const worker = createPushWorker({ queue, deliver, log, batch: 10 });
    expect(worker.enabled).toBe(true);

    expect(await worker.runPass()).toEqual({ reminders: 2, sent: 1, retry: 2, gone: 1, failed: 1 });
    // One claim per push, and one more that finds the queue empty.
    expect(calls.filter((call) => call.startsWith("claim"))).toEqual(Array(6).fill("claim:1"));
    expect(calls.slice(0, 2)).toEqual(["reminders", "claim:1"]);
    expect(given).toEqual(rows);
    // A deliver that throws is a retry, never a lost row.
    expect(recorded).toEqual([
      [rows[0]!.deliveryId, "sent"],
      [rows[1]!.deliveryId, "gone"],
      [rows[2]!.deliveryId, "retry"],
      [rows[3]!.deliveryId, "retry"],
      [rows[4]!.deliveryId, "failed"],
    ]);
    expect(lines).toEqual([
      {
        level: "info",
        event: PUSH_RUN_EVENT,
        fields: { reminders: 2, sent: 1, retry: 2, gone: 1, failed: 1 },
      },
    ]);
    // No line names an endpoint or a notification.
    expect(JSON.stringify(lines)).not.toMatch(/fcm\.googleapis|demo-\d|1111/u);
  });

  it("never sends a delivery the queue dropped while an earlier push was on its way", async () => {
    const rows = [1, 2, 3].map(delivery);
    const { queue, recorded } = fakeQueue(rows);
    // While the first push is sent, the subscription of the second is withdrawn.
    const { deliver, given } = scripted([]);
    const withdrawing: PushDeliver = async (row) => {
      if (row.deliveryId === delivery(1).deliveryId) rows.splice(0, 1);
      return deliver(row);
    };
    const worker = createPushWorker({ queue, deliver: withdrawing, log: () => undefined });
    expect(await worker.runPass()).toEqual({ reminders: 0, sent: 2, retry: 0, gone: 0, failed: 0 });
    expect(given.map((row) => row.notificationId)).toEqual([
      delivery(1).notificationId,
      delivery(3).notificationId,
    ]);
    expect(recorded.map(([id]) => id)).not.toContain(delivery(2).deliveryId);
  });

  it("claims at most the batch", async () => {
    const remaining = [1, 2, 3].map(delivery);
    const { queue, calls } = fakeQueue(remaining);
    const worker = createPushWorker({
      queue,
      deliver: scripted([]).deliver,
      log: () => undefined,
      batch: 2,
    });
    expect(await worker.runPass()).toEqual({ reminders: 0, sent: 2, retry: 0, gone: 0, failed: 0 });
    expect(calls.filter((call) => call.startsWith("claim"))).toEqual(["claim:1", "claim:1"]);
    expect(remaining).toEqual([delivery(3)]);
  });

  it("logs nothing for an empty pass", async () => {
    const { queue } = fakeQueue([]);
    const { lines, log } = logger();
    const worker = createPushWorker({ queue, deliver: scripted([]).deliver, log });
    expect(await worker.runPass()).toEqual({ reminders: 0, sent: 0, retry: 0, gone: 0, failed: 0 });
    expect(lines).toEqual([]);
  });

  it("a pass whose queue throws logs a closed code, never the error, and answers null", async () => {
    const { lines, log } = logger();
    const queue: PushQueue = {
      deadlineReminders: async () => {
        throw new Error("connection refused at fcm.googleapis.com");
      },
      claim: async () => [],
      record: async () => true,
    };
    const worker = createPushWorker({ queue, deliver: scripted([]).deliver, log });
    expect(await worker.runPass()).toBeNull();
    expect(lines).toEqual([
      { level: "warn", event: PUSH_FAILED_EVENT, fields: { code: "pass_threw" } },
    ]);
  });
});

describe("push worker schedule", () => {
  it("runs a pass on start, then one per interval, and none after stop", async () => {
    const { queue, calls } = fakeQueue([]);
    const pending: (() => void)[] = [];
    const timers = {
      setTimeout: (run: () => void) => pending.push(run),
      clearTimeout: () => undefined,
    };
    const worker = createPushWorker({
      queue,
      deliver: scripted([]).deliver,
      log: () => undefined,
      timers,
    });
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    const passes = () => calls.filter((call) => call === "reminders").length;
    worker.start();
    await settle();
    expect(passes()).toBe(1);
    pending.shift()?.();
    await settle();
    expect(passes()).toBe(2);
    await worker.stop();
    pending.shift()?.();
    await settle();
    expect(passes()).toBe(2);
    expect(await worker.runPass()).toBeNull();
  });

  it("refuses a bad interval or batch", () => {
    const { queue } = fakeQueue([]);
    const base = { queue, deliver: null, log: () => undefined };
    expect(() => createPushWorker({ ...base, intervalMs: 10 })).toThrow(TypeError);
    expect(() => createPushWorker({ ...base, batch: 0 })).toThrow(TypeError);
    expect(() => createPushWorker({ ...base, batch: 101 })).toThrow(TypeError);
  });
});
