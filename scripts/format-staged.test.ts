import { describe, expect, it } from "vitest";

import { chunk, MAX_CHARS, MAX_FILES } from "./format-staged.ts";

const paths = (n: number, length: number): string[] =>
  Array.from({ length: n }, (_, i) => `${String(i).padStart(length, "0")}.ts`);

describe("chunk", () => {
  it("keeps every path once, in order", () => {
    const files = paths(1000, 60);
    expect(chunk(files).flat()).toEqual(files);
  });

  it("keeps each part under the character and file budget", () => {
    for (const part of chunk(paths(1000, 60))) {
      expect(part.join(" ").length).toBeLessThanOrEqual(MAX_CHARS);
      expect(part.length).toBeLessThanOrEqual(MAX_FILES);
    }
    expect(MAX_CHARS).toBeLessThan(8191);
  });

  it("splits by count when the paths are short", () => {
    const parts = chunk(paths(450, 1));
    expect(parts.map((part) => part.length)).toEqual([MAX_FILES, MAX_FILES, 50]);
  });

  it("puts a path longer than the budget in a part of its own", () => {
    const long = "x".repeat(MAX_CHARS + 10);
    expect(chunk(["a.ts", long, "b.ts"])).toEqual([["a.ts"], [long], ["b.ts"]]);
  });

  it("returns no part for no paths", () => {
    expect(chunk([])).toEqual([]);
  });
});
