import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { writeOutputs } from "./output.ts";
import type { RunOutput } from "./run.ts";

function result(status: "ok" | "manual"): RunOutput {
  return {
    proposals:
      status === "ok"
        ? ([{ faculties: [{ key: "erf" }] }] as unknown as RunOutput["proposals"])
        : [],
    report: {
      generatedAt: "2026-12-04T00:00:00.000Z",
      faculties: [{ key: "erf", status }],
    } as unknown as RunOutput["report"],
    state: { hashes: {}, proposals: {} },
  };
}

describe("writeOutputs", () => {
  it("removes the earlier proposal of a faculty that went to manual handling", () => {
    const dir = mkdtempSync(join(tmpdir(), "rokovi-"));
    writeOutputs(dir, result("ok"));
    expect(existsSync(join(dir, "erf.json"))).toBe(true);
    writeFileSync(join(dir, "ostalo.json"), "{}");
    writeOutputs(dir, result("manual"));
    expect(existsSync(join(dir, "erf.json"))).toBe(false);
    expect(existsSync(join(dir, "ostalo.json"))).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, "izvjestaj.json"), "utf8")).faculties[0].status).toBe(
      "manual",
    );
  });
});
