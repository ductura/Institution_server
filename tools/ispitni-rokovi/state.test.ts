import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { parseState, readState } from "./state.ts";

const proposal = { schema: "ductura-local-calendar-proposal/1", terms: [] };

describe("readState", () => {
  const dir = mkdtempSync(join(tmpdir(), "rokovi-state-"));

  it("treats a missing file as the first run", () => {
    expect(readState(join(dir, "missing.json"))).toBeNull();
  });

  it("reads a valid state file", () => {
    const path = join(dir, "ok.json");
    const state = {
      hashes: { "https://a.example/": "a".repeat(64) },
      proposals: { erf: proposal },
    };
    writeFileSync(path, JSON.stringify(state));
    expect(readState(path)).toEqual(state);
  });

  it("stops on a corrupt file instead of silently dropping the baseline", () => {
    const path = join(dir, "corrupt.json");
    writeFileSync(path, "{ not json");
    expect(() => readState(path)).toThrow();
  });

  it.each([
    ["null", "null"],
    ["array", "[]"],
    ["no proposals", JSON.stringify({ hashes: {} })],
    ["bad hash", JSON.stringify({ hashes: { u: "x" }, proposals: {} })],
    [
      "foreign proposal",
      JSON.stringify({ hashes: {}, proposals: { erf: { schema: "x", terms: [] } } }),
    ],
  ])("rejects a file that is not collector state (%s)", (_name, raw) => {
    expect(() => parseState(raw)).toThrow("not a collector state file");
  });
});
