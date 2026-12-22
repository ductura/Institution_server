// ARH-C1: the statement of the request keys port. The shared port itself (transaction of the count,
// closed errors, refused cuts) is tested in problem-report-retention.test.ts, the function in
// db/main/tests/436-request-key.sql.
import { describe, expect, it, vi } from "vitest";

import type { RetentionPool } from "./problem-report-retention.ts";
import { createRequestKeyRetention } from "./request-key-retention.ts";

const CUT = new Date("2026-12-21T10:00:00.000Z");
const PURGE = "SELECT app.purge_request_keys($1::timestamptz) AS deleted";

describe("createRequestKeyRetention", () => {
  it("purges with app.purge_request_keys and counts by a call it rolls back", async () => {
    const query = vi.fn(async (_text: string, _values?: unknown) => ({ rows: [{ deleted: 3 }] }));
    const onClient = vi.fn(async (_text: string, _values?: unknown) => ({
      rows: [{ deleted: 4 }],
    }));
    const release = vi.fn();
    const pool = {
      query,
      connect: async () => ({ query: onClient, release }),
    } as unknown as RetentionPool;
    const port = createRequestKeyRetention(pool);
    expect(await port.purge(CUT)).toBe(3);
    expect(query.mock.calls).toEqual([[PURGE, [CUT.toISOString()]]]);
    expect(await port.count(CUT)).toBe(4);
    expect(onClient.mock.calls.map(([text]) => text)).toEqual(["BEGIN", PURGE, "ROLLBACK"]);
    expect(release).toHaveBeenCalledTimes(1);
  });
});
