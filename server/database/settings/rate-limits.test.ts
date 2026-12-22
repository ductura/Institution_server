// ARH-S5g: the reader of the stored rate limits over a fake query with
// invented values. The SQL side is db/main/tests/030-institution-access-matrix.sql.
import { describe, expect, it, vi } from "vitest";

import { createRateLimitSettingsReader } from "./rate-limits.ts";

const KEY = "network.rate_limit_default_per_ip";

describe("createRateLimitSettingsReader", () => {
  it("reads settings.rate_limits() and hands the values over as stored", async () => {
    const query = vi.fn(async (_text: string) => ({
      rows: [
        { key: KEY, value: 7 },
        { key: "network.rate_limit_save_per_ip", value: "7" },
      ],
    }));
    const values = await createRateLimitSettingsReader(query)();
    expect([...values]).toEqual([
      [KEY, 7],
      ["network.rate_limit_save_per_ip", "7"],
    ]);
    expect(query.mock.calls).toEqual([["SELECT key, value FROM settings.rate_limits()"]]);
  });

  it("rejects malformed rows and a failed query", async () => {
    const malformed = [
      [{ value: 7 }],
      [
        { key: KEY, value: 7 },
        { key: KEY, value: 8 },
      ],
    ];
    for (const rows of malformed) {
      await expect(createRateLimitSettingsReader(async () => ({ rows }))()).rejects.toThrow();
    }
    const failing = createRateLimitSettingsReader(async () => {
      throw new Error("synthetic");
    });
    await expect(failing()).rejects.toThrow("synthetic");
  });
});
