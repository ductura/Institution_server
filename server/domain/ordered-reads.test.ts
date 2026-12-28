import { describe, expect, it } from "vitest";

import { EVIDENCE_READ_AHEAD, orderedReads } from "./ordered-reads.ts";

type Pending = { resolve: (value: string) => void; reject: (error: Error) => void };

/** Reads that end only when the test says so. */
function controlled() {
  const pending = new Map<number, Pending>();
  const started: number[] = [];
  const read = (index: number) =>
    new Promise<string>((resolve, reject) => {
      started.push(index);
      pending.set(index, { resolve, reject });
    });
  return { read, started, at: (index: number) => pending.get(index) as Pending };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("orderedReads", () => {
  it("gives the results in order when the reads end in reverse", async () => {
    const { read, started, at } = controlled();
    const take = orderedReads({ to: 4, limit: 4, firstAlone: false, read });
    const taken: string[] = [];
    const all = (async () => {
      for (let index = 0; index < 4; index++) taken.push(await take(index));
    })();
    await tick();
    expect(started).toEqual([0, 1, 2, 3]);
    for (const index of [3, 2, 1]) at(index).resolve(`r${index}`);
    await tick();
    expect(taken).toEqual([]);
    at(0).resolve("r0");
    await all;
    expect(taken).toEqual(["r0", "r1", "r2", "r3"]);
  });

  it("reports the first failure of the order, not the one that ended first, and starts no more", async () => {
    const { read, started, at } = controlled();
    const take = orderedReads({ to: 100, limit: 3, firstAlone: false, read });
    const first = take(0);
    at(2).reject(new Error("later"));
    at(1).reject(new Error("earlier"));
    at(0).resolve("r0");
    await expect(first).resolves.toBe("r0");
    await expect(take(1)).rejects.toThrow("earlier");
    await tick();
    expect(started).toEqual([0, 1, 2, 3]);
  });

  it("never has more than the limit started and not taken, nor reads past the end", async () => {
    let open = 0;
    let most = 0;
    const seen: number[] = [];
    const take = orderedReads({
      from: 5,
      to: 105,
      read: async (index) => {
        most = Math.max(most, ++open);
        await tick();
        open--;
        return index;
      },
    });
    for (let index = 5; index < 105; index++) seen.push(await take(index));
    expect(seen).toEqual(Array.from({ length: 100 }, (_, offset) => offset + 5));
    expect(most).toBe(EVIDENCE_READ_AHEAD);
  });

  it("reads the first one alone, so a silent storage is asked once", async () => {
    const { read, started, at } = controlled();
    const take = orderedReads({ to: 10, limit: 4, read });
    const first = take(0);
    await tick();
    expect(started).toEqual([0]);
    at(0).resolve("r0");
    await first;
    void take(1);
    expect(started).toEqual([0, 1, 2, 3, 4]);
  });

  it("turns a read that throws at once into a rejection of its own turn", async () => {
    const take = orderedReads({
      to: 3,
      firstAlone: false,
      read: (index) => {
        if (index === 1) throw new Error("sync");
        return Promise.resolve(index);
      },
    });
    await expect(take(0)).resolves.toBe(0);
    await expect(take(1)).rejects.toThrow("sync");
  });

  it("refuses an index taken out of order", async () => {
    const take = orderedReads({ to: 3, read: (index) => Promise.resolve(index) });
    await take(0);
    await expect(take(0)).rejects.toThrow(RangeError);
    await expect(take(3)).rejects.toThrow(RangeError);
  });
});
