import { describe, expect, it } from "vitest";

import type { EvidenceEvent, EvidenceStepReplayerV2 } from "../../domain/index.ts";

import {
  REPLAY_TURN_MS,
  replayInTurns,
  replayWithinBudget,
  replayWithinWork,
} from "./replay-turns.ts";

const EVENT = {} as EvidenceEvent;

/** Adds 1 per part; each part costs `cost` ms on `clock`. */
function counting(parts: number, cost: number) {
  const clock = { ms: 0, applied: 0 };
  const replayer: EvidenceStepReplayerV2<number> = {
    transactionFormat: "test",
    load: () => 0,
    apply: () => {
      throw new Error("the parts are read instead");
    },
    *applyInParts(document) {
      let next = document;
      for (let index = 0; index < parts; index += 1) {
        yield;
        clock.ms += cost;
        clock.applied += 1;
        next += 1;
      }
      return next;
    },
    toCanonical: (document) => document,
  };
  return { clock, replayer, now: () => clock.ms };
}

describe("replayWithinBudget", () => {
  it("stops inside one event once its own work has spent the budget", async () => {
    const { clock, replayer, now } = counting(1_000, 10);
    const bounded = replayWithinBudget(replayer, { limitMs: 100, now });
    await expect(bounded.replayer.apply(0, EVENT)).rejects.toThrow("replay_budget_exceeded");
    expect(bounded.exceeded()).toBe(true);
    expect(clock.applied).toBe(11);
    // Once spent, no later event starts.
    await expect(bounded.replayer.apply(0, EVENT)).rejects.toThrow("replay_budget_exceeded");
    expect(clock.applied).toBe(11);
  });

  it("gives the replayer's own result within the budget", async () => {
    const { replayer, now } = counting(10, 10);
    const bounded = replayWithinBudget(replayer, { limitMs: 100, now });
    expect(await bounded.replayer.apply(5, EVENT)).toBe(15);
    expect(bounded.exceeded()).toBe(false);
  });

  it("does not count the time other requests take in a pause", async () => {
    const { clock, replayer, now } = counting(10, 10);
    let pauses = 0;
    const pause = () => {
      pauses += 1;
      clock.ms += 1_000;
      return Promise.resolve();
    };
    const bounded = replayWithinBudget(replayer, { limitMs: 100, now }, { now, pause });
    expect(await bounded.replayer.apply(0, EVENT)).toBe(10);
    expect(pauses).toBeGreaterThan(0);
    expect(bounded.exceeded()).toBe(false);
  });

  it("starts the first event of a replayer without parts, and none after the budget", async () => {
    let ms = 0;
    const whole: EvidenceStepReplayerV2<number> = {
      transactionFormat: "test",
      load: () => 0,
      apply: (document) => {
        ms += 50;
        return document + 1;
      },
      toCanonical: (document) => document,
    };
    const bounded = replayWithinBudget(whole, { limitMs: 10, now: () => ms });
    expect(await bounded.replayer.apply(0, EVENT)).toBe(1);
    await expect(bounded.replayer.apply(1, EVENT)).rejects.toThrow();
    expect(bounded.exceeded()).toBe(true);
  });
});

describe("replayWithinWork", () => {
  /** Adds 1 per part; each part counts `works` in turn. */
  const working = (works: readonly number[]) => {
    let applied = 0;
    const replayer: EvidenceStepReplayerV2<number> = {
      transactionFormat: "test",
      load: () => 0,
      apply: () => {
        throw new Error("the parts are read instead");
      },
      *applyInParts(document) {
        let next = document;
        for (const work of works) {
          applied += 1;
          next += 1;
          yield work;
        }
        return next;
      },
      toCanonical: (document) => document,
    };
    return { replayer, applied: () => applied };
  };

  it("takes work up to the limit exactly, added over all events", async () => {
    const bounded = replayWithinWork(working([30, 20]).replayer, 100);
    expect(await bounded.replayer.apply(0, EVENT)).toBe(2);
    expect(await bounded.replayer.apply(2, EVENT)).toBe(4);
    expect(bounded.work()).toBe(100);
    expect(bounded.exceeded()).toBe(false);
  });

  it("stops at the part that goes one above the limit, and starts nothing after it", async () => {
    const { replayer, applied } = working([60, 40, 1]);
    const bounded = replayWithinWork(replayer, 99);
    await expect(bounded.replayer.apply(0, EVENT)).rejects.toThrow("replay_work_exceeded");
    expect(bounded.exceeded()).toBe(true);
    expect(applied()).toBe(2);
    await expect(bounded.replayer.apply(0, EVENT)).rejects.toThrow("replay_work_exceeded");
    expect(applied()).toBe(2);
  });

  it("ends the same way however slow the clock is, and still lets others in", async () => {
    let ms = 0;
    let pauses = 0;
    const pace = {
      now: () => (ms += 60_000),
      pause: () => {
        pauses += 1;
        return Promise.resolve();
      },
    };
    const bounded = replayWithinWork(working([30, 20]).replayer, 50, pace);
    expect(await bounded.replayer.apply(0, EVENT)).toBe(2);
    expect(bounded.exceeded()).toBe(false);
    expect(pauses).toBeGreaterThan(0);
  });
});

describe("replayInTurns", () => {
  it("lets other requests in after every turn of work, also inside one event", async () => {
    const { replayer, now } = counting(100, REPLAY_TURN_MS / 4);
    let pauses = 0;
    const pause = () => {
      pauses += 1;
      return Promise.resolve();
    };
    expect(await replayInTurns(replayer, undefined, { now, pause }).apply(0, EVENT)).toBe(100);
    expect(pauses).toBe(24);
  });

  it("runs what waits on the event loop before a long event ends", async () => {
    let ms = 0;
    const { replayer } = counting(10, 0);
    const order: string[] = [];
    setImmediate(() => order.push("other request"));
    const pause = () => new Promise<void>((resolve) => setImmediate(resolve));
    const paced = replayInTurns(replayer, undefined, { now: () => (ms += REPLAY_TURN_MS), pause });
    await paced.apply(0, EVENT);
    order.push("event");
    expect(order).toEqual(["other request", "event"]);
  });
});
