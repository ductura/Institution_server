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

  describe("bounds of the kept answers", () => {
    // An answer of n characters counts for more than 2n, so these four fit two by two.
    const answer = (length: number): BulkAnswer => ({ status: 200, body: "x".repeat(length) });
    const BIG = 1_000;
    const TWO_BIG = 7_000;
    const MANY = 1_000;

    function cacheWith(bounds: {
      keysPerAccount?: number;
      sizePerAccount?: number;
      size?: number;
    }) {
      const cache = createReplayCache(() => 0, 10_000, 1000, {
        keysPerAccount: MANY,
        sizePerAccount: 1_000_000,
        size: 1_000_000,
        ...bounds,
      });
      return {
        cache,
        ask: (account: string, key: string, length = 0) =>
          cache.run(
            key,
            "a",
            async () => answer(length),
            async () => account,
          ),
        // A kept key refuses another body; a key that left computes again and is refused here.
        kept: async (key: string) =>
          (await cache.run(key, "other", async () => ({ status: 404, code: "not_found" }))) ===
          "conflict",
      };
    }

    it("an account holds at most its number of keys, and takes none from another", async () => {
      const { ask, kept } = cacheWith({ keysPerAccount: 2 });
      await ask("vesna", "v1");
      for (const key of ["m1", "m2", "m3"]) await ask("marko", key);
      expect(await kept("m1")).toBe(false);
      expect(await kept("m2")).toBe(true);
      expect(await kept("m3")).toBe(true);
      expect(await kept("v1")).toBe(true);
    });

    it("an account holds at most its size of answers, and takes none from another", async () => {
      const { ask, kept } = cacheWith({ sizePerAccount: TWO_BIG });
      await ask("vesna", "v1", BIG);
      for (const key of ["m1", "m2", "m3"]) await ask("marko", key, BIG);
      expect(await kept("m1")).toBe(false);
      expect(await kept("m2")).toBe(true);
      expect(await kept("m3")).toBe(true);
      expect(await kept("v1")).toBe(true);
    });

    it("all accounts together hold at most the size of the memory, the oldest leaving first", async () => {
      const { ask, kept } = cacheWith({ size: TWO_BIG });
      for (const account of ["ana", "vesna", "marko"]) await ask(account, account, BIG);
      expect(await kept("ana")).toBe(false);
      expect(await kept("vesna")).toBe(true);
      expect(await kept("marko")).toBe(true);
    });

    it("a key that left frees its size", async () => {
      const { ask, kept } = cacheWith({ keysPerAccount: 1, size: TWO_BIG });
      await ask("vesna", "v1", BIG);
      for (const key of ["m1", "m2", "m3", "m4"]) await ask("marko", key, BIG);
      expect(await kept("v1")).toBe(true);
      expect(await kept("m4")).toBe(true);
    });

    it("an answer above the bound of an account is answered, not kept, and removes nothing", async () => {
      const { ask, kept } = cacheWith({ sizePerAccount: TWO_BIG });
      await ask("vesna", "v1", BIG);
      expect(await ask("vesna", "v2", TWO_BIG)).toEqual(answer(TWO_BIG));
      expect(await kept("v2")).toBe(false);
      expect(await kept("v1")).toBe(true);
    });

    it("a running request does not leave for the size, so its repeat computes once", async () => {
      const { cache, ask } = cacheWith({ size: TWO_BIG });
      let release: (settled: BulkAnswer) => void = () => {};
      const compute = vi.fn(() => new Promise<BulkAnswer>((resolve) => (release = resolve)));
      const first = cache.run("running", "a", compute);
      for (const key of ["m1", "m2", "m3"]) await ask("marko", key, BIG);
      const second = cache.run("running", "a", compute);
      release(OK);
      expect(await Promise.all([first, second])).toEqual([OK, OK]);
      expect(compute).toHaveBeenCalledTimes(1);
    });
  });
});
