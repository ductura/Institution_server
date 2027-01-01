// The gate for a type the web does not read yet. No type is held back today (ED-FAK-05-SRV), so it
// is exercised here with one held back, for the next type that waits for the web.
import { describe, expect, it, vi } from "vitest";

import { holdsOnlyWrittenSources, isWrittenSourceType } from "./validate-sources.ts";

vi.mock("./schema.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  ...Object.fromEntries([["SOURCE_TYPES_NOT_WRITTEN", ["dataset"]]]),
}));

describe("a source type held back", () => {
  it("is not written into a work, while the others are", () => {
    expect(isWrittenSourceType("dataset")).toBe(false);
    expect(isWrittenSourceType("thesis")).toBe(true);
    const held = {
      schemaVersion: 5,
      sources: [{ type: "book" as const }, { type: "dataset" as const }],
    };
    expect(holdsOnlyWrittenSources(held)).toBe(false);
  });
});
