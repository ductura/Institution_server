// ARH-C1: the request keys job over an in-memory port. The deletion itself is tested on PostgreSQL
// in db/main/tests/436-request-key.sql, the registration in server/http/worker-composition.test.ts.
import { describe, expect, it, vi } from "vitest";

import { purgeRequestKeysJob, requestKeysCut } from "./purge-request-keys.ts";

const SLOT = new Date("2026-12-22T10:00:00.000Z");
const SIGNAL = new AbortController().signal;

describe("purge_request_keys", () => {
  it("runs once an hour under its own name and only counts until the owner decides", () => {
    const job = purgeRequestKeysJob({ purge: async () => 0, count: async () => 0 });
    expect(job).toMatchObject({ name: "purge_request_keys", mode: "dry-run", everyMs: 3_600_000 });
    expect(Object.isFrozen(job)).toBe(true);
  });

  it("keeps a key 24 hours before the slot, for the deletion and for the count", async () => {
    const purge = vi.fn(async (_before: Date) => 2);
    const count = vi.fn(async (_before: Date) => 5);
    const job = purgeRequestKeysJob({ purge, count });
    expect(await job.candidates(SLOT, SIGNAL)).toBe(5);
    expect(purge).not.toHaveBeenCalled();
    expect(await job.execute(SLOT, SIGNAL)).toBe(2);
    expect(requestKeysCut(SLOT).toISOString()).toBe("2026-12-21T10:00:00.000Z");
    expect(purge.mock.calls).toEqual([[requestKeysCut(SLOT)]]);
    expect(count.mock.calls).toEqual([[requestKeysCut(SLOT)]]);
  });

  it("passes a port failure through unchanged", async () => {
    const failure = new Error("purge_unavailable");
    const job = purgeRequestKeysJob({ purge: () => Promise.reject(failure), count: async () => 0 });
    await expect(job.execute(SLOT, SIGNAL)).rejects.toBe(failure);
  });
});
