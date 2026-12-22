import { describe, expect, it } from "vitest";

import { requestIds, seededUuid } from "./index.ts";

const KEY = "0f0f0f0f-0000-4000-8000-0000000000ab";
const OTHER = "0f0f0f0f-0000-4000-8000-0000000000ac";
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("ids read from the request key (ARH-S9b)", () => {
  it("gives the same id for the same key in the same place, and another one otherwise", () => {
    const first = requestIds(["work.imports.post", "a"], KEY);
    expect(first.id).toMatch(UUID_V4);
    expect(requestIds(["work.imports.post", "a"], KEY)).toEqual(first);
    const others = [
      requestIds(["work.imports.post", "a"], OTHER),
      requestIds(["work.imports.post", "b"], KEY),
      requestIds(["work.milestone-versions.post", "a"], KEY),
    ].map(({ id }) => id);
    expect(new Set([first.id, ...others]).size).toBe(4);
  });

  it("does not mix two places whose parts read the same when joined", () => {
    expect(requestIds(["a", "bc"], KEY).id).not.toBe(requestIds(["ab", "c"], KEY).id);
  });

  it("gives a repeatable row of distinct ids, none of them the id of the import", () => {
    const { id, idSeed } = requestIds(["work.imports.post", "a"], KEY);
    const take = () => {
      const next = seededUuid(idSeed);
      return Array.from({ length: 200 }, () => next());
    };
    const ids = take();
    expect(take()).toEqual(ids);
    expect(new Set([id, ...ids]).size).toBe(201);
    for (const one of ids) expect(one).toMatch(UUID_V4);
  });
});
