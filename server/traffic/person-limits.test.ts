import { describe, expect, it } from "vitest";

import { createPersonLimits } from "./person-limits.ts";

const OPTIONS = {
  windowMs: 60_000,
  perWindow: 2,
  atOnce: 1,
  busyRetrySeconds: 5,
  runningMax: 2,
};
function setUp() {
  let at = 0;
  const limits = createPersonLimits(OPTIONS, () => at);
  const enter = (person: string) => {
    const place = limits.enter(person);
    if (!place.ok) throw new Error(`refused for ${place.retryAfter} s`);
    return place;
  };
  return { limits, enter, to: (ms: number) => void (at = ms) };
}

describe("limits of heavy work per person", () => {
  it("refuses over the window with the rest of it, and opens a new one", () => {
    const { limits, enter, to } = setUp();
    enter("ana").leave();
    enter("ana").leave();
    to(10_500);
    expect(limits.enter("ana")).toEqual({ ok: false, retryAfter: 50 });
    expect(limits.enter("dora")).toMatchObject({ ok: true });
    to(60_000);
    expect(limits.enter("ana")).toMatchObject({ ok: true });
  });

  it("refuses at once, and a refusal costs nothing", () => {
    const { limits, enter } = setUp();
    const first = enter("ana");
    expect(limits.enter("ana")).toEqual({ ok: false, retryAfter: 5 });
    first.leave();
    enter("ana");
  });

  it("gives a place back only once", () => {
    const { limits, enter } = setUp();
    const first = enter("ana");
    first.leave();
    enter("ana");
    first.leave();
    expect(limits.enter("ana")).toMatchObject({ ok: false });
  });

  it("keeps a running request over the end of its window", () => {
    const { limits, enter, to } = setUp();
    const first = enter("ana");
    to(120_000);
    enter("dora");
    expect(limits.enter("ana")).toEqual({ ok: false, retryAfter: 5 });
    first.leave();
    enter("ana");
  });

  it("bounds the work of the whole process", () => {
    const { limits } = setUp();
    const first = limits.start();
    expect(limits.start()).not.toBeNull();
    expect(limits.start()).toBeNull();
    first?.();
    first?.();
    expect(limits.start()).not.toBeNull();
    expect(limits.start()).toBeNull();
  });
});
