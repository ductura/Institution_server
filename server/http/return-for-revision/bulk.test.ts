// NF-N-SKUPNO-SRV: the memory of request keys of the teacher's actions on several students or
// works. The same key and body answer once; another body is a conflict; a refusal or a failure
// is forgotten; two requests at once compute once; a key expires and the memory stays bounded.
import { describe, expect, it, vi } from "vitest";

import { createReplayCache, type BulkAnswer } from "./bulk.ts";

const OK: BulkAnswer = { status: 200, body: { items: [] } };

describe("createReplayCache", () => {
  it("answers the same key and body from memory and another body under it is a conflict", async () => {
    const cache = createReplayCache();
    const compute = vi.fn(async () => OK);
    expect(await cache.run("k", "a", compute)).toBe(OK);
    expect(await cache.run("k", "a", compute)).toBe(OK);
    expect(await cache.run("k", "b", compute)).toBe("conflict");
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it("keeps keys apart", async () => {
    const cache = createReplayCache();
    const compute = vi.fn(async () => OK);
    await cache.run("k1", "a", compute);
    await cache.run("k2", "b", compute);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it("forgets a refusal and a failure, so the key can answer later", async () => {
    const cache = createReplayCache();
    expect(await cache.run("k", "a", async () => ({ status: 404, code: "not_found" }))).toEqual({
      status: 404,
      code: "not_found",
    });
    await expect(cache.run("k", "b", () => Promise.reject(new Error("down")))).rejects.toThrow(
      "down",
    );
    expect(await cache.run("k", "c", async () => OK)).toBe(OK);
  });

  it("two requests at once with one key compute once", async () => {
    const cache = createReplayCache();
    let release: (answer: BulkAnswer) => void = () => {};
    const compute = vi.fn(() => new Promise<BulkAnswer>((resolve) => (release = resolve)));
    const first = cache.run("k", "a", compute);
    const second = cache.run("k", "a", compute);
    const other = cache.run("k", "b", compute);
    expect(await other).toBe("conflict");
    release(OK);
    expect(await first).toBe(OK);
    expect(await second).toBe(OK);
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it("a key expires after its time", async () => {
    let now = 0;
    const cache = createReplayCache(() => now, 10, 1000);
    const compute = vi.fn(async () => OK);
    await cache.run("k", "a", compute);
    now = 999;
    expect(await cache.run("k", "b", compute)).toBe("conflict");
    now = 1000;
    expect(await cache.run("k", "b", compute)).toBe(OK);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it("holds at most its limit of keys, the oldest leaving first", async () => {
    const cache = createReplayCache(() => 0, 2, 1000);
    const compute = vi.fn(async () => OK);
    await cache.run("k1", "a", compute);
    await cache.run("k2", "a", compute);
    await cache.run("k3", "a", compute);
    // k1 left: another body under it is no conflict any more.
    expect(await cache.run("k1", "b", compute)).toBe(OK);
    expect(await cache.run("k3", "b", compute)).toBe("conflict");
  });
});
