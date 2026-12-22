import { expect, it, vi } from "vitest";

import { createOnce, type OnceRequest } from "./once.ts";

const REQUEST: OnceRequest = {
  token: "A".repeat(43),
  contractId: "teacher.work-grade.put",
  requestKey: "zahtjev-0001",
  sent: ["izmisljeni-rad", "4", null],
};

it("computes every request without a key", async () => {
  const once = createOnce<number>(() => true);
  const compute = vi.fn(async () => 1);
  const request = { ...REQUEST, requestKey: undefined };
  expect(await once(request, compute)).toEqual({ result: 1, kept: false });
  expect(await once(request, compute)).toEqual({ result: 1, kept: false });
  expect(compute).toHaveBeenCalledTimes(2);
});

it("keeps one answer per session, route and key, also for two requests at once", async () => {
  const once = createOnce<number>(() => true);
  let n = 0;
  const compute = vi.fn(async () => ++n);
  const both = await Promise.all([once(REQUEST, compute), once(REQUEST, compute)]);
  expect(both).toEqual([
    { result: 1, kept: false },
    { result: 1, kept: true },
  ]);
  expect(await once({ ...REQUEST, sent: ["izmisljeni-rad", "5", null] }, compute)).toBe("conflict");
  expect(compute).toHaveBeenCalledTimes(1);
  expect(await once({ ...REQUEST, token: "B".repeat(43) }, compute)).toEqual({
    result: 2,
    kept: false,
  });
  expect(await once({ ...REQUEST, contractId: "drugi" }, compute)).toEqual({
    result: 3,
    kept: false,
  });
});

it("forgets a refused result, so a retry computes again", async () => {
  const once = createOnce<string>((result) => result === "ok");
  expect(await once(REQUEST, async () => "conflict")).toEqual({ result: "conflict", kept: false });
  expect(await once(REQUEST, async () => "ok")).toEqual({ result: "ok", kept: false });
  expect(await once(REQUEST, async () => "ne")).toEqual({ result: "ok", kept: true });
});
