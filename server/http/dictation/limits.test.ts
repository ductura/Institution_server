import { expect, it } from "vitest";

import { DICTATION_AT_ONCE, DICTATION_PER_MINUTE } from "../../contracts/index.ts";

import {
  createDictationLimits,
  DICTATION_BUSY_RETRY_SECONDS,
  DICTATION_RUNNING_MAX,
} from "./limits.ts";

it("limits the pieces of one person in a minute, apart from every other person", () => {
  let at = 0;
  const limits = createDictationLimits(() => at);
  const send = (person: string) => {
    const place = limits.enter(person);
    if (place.ok) place.leave();
    return place;
  };
  for (let n = 0; n < DICTATION_PER_MINUTE; n += 1) expect(send("a").ok).toBe(true);
  at = 15_500;
  expect(send("a")).toEqual({ ok: false, retryAfter: 45 });
  expect(send("b").ok).toBe(true);
  at = 60_000;
  expect(send("a").ok).toBe(true);
});

it("limits the pieces of one person at the same time and gives a place back once", () => {
  let at = 0;
  const limits = createDictationLimits(() => at);
  const places = Array.from({ length: DICTATION_AT_ONCE }, () => limits.enter("a"));
  expect(places.every((place) => place.ok)).toBe(true);
  const full = { ok: false, retryAfter: DICTATION_BUSY_RETRY_SECONDS };
  expect(limits.enter("a")).toEqual(full);
  // A new minute does not forget what still runs.
  at = 120_000;
  expect(limits.enter("a")).toEqual(full);
  const [first] = places;
  if (first?.ok) {
    first.leave();
    first.leave();
  }
  expect(limits.enter("a").ok).toBe(true);
  expect(limits.enter("a")).toEqual(full);
});

it("limits what the process recognises at the same time, of all people", () => {
  const limits = createDictationLimits();
  const running = Array.from({ length: DICTATION_RUNNING_MAX }, () => limits.start());
  expect(running.every((finish) => finish !== null)).toBe(true);
  expect(limits.start()).toBeNull();
  running[0]!();
  running[0]!();
  expect(limits.start()).not.toBeNull();
  expect(limits.start()).toBeNull();
});
