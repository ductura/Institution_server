// PIL-PRIJAVA-PROBLEMA-SRV: the worker's retention port over a scripted pool.
// The function itself is tested on PostgreSQL in
// db/main/tests/340-problem-report-context-retention.sql.
import { describe, expect, it, vi } from "vitest";

import {
  createProblemReportRetention,
  ProblemReportRetentionError,
  PURGE_PROBLEM_REPORTS_SQL,
  type RetentionPool,
} from "./problem-report-retention.ts";

const CUT = new Date("2026-06-14T00:00:00.000Z");
const dbError = (code: string) => Object.assign(new Error("synthetic database text"), { code });

type Answer = (text: string) => { rows: Record<string, unknown>[] } | Error;

function scripted(answer: Answer) {
  const calls: Array<{ on: "pool" | "client"; text: string; values: unknown }> = [];
  const release = vi.fn();
  const run = (on: "pool" | "client") => async (text: string, values?: unknown) => {
    calls.push({ on, text, values });
    const result = answer(text);
    if (result instanceof Error) throw result;
    return result;
  };
  const pool = {
    query: run("pool"),
    connect: async () => ({ query: run("client"), release }),
  } as unknown as RetentionPool;
  return { pool, calls, release };
}

describe("createProblemReportRetention", () => {
  it("purges with one statement on the pool and returns the count", async () => {
    const { pool, calls } = scripted(() => ({ rows: [{ deleted: 2 }] }));
    expect(await createProblemReportRetention(pool).purge(CUT)).toBe(2);
    expect(calls).toEqual([
      { on: "pool", text: PURGE_PROBLEM_REPORTS_SQL, values: ["2026-06-14T00:00:00.000Z"] },
    ]);
  });

  it("counts on one borrowed connection inside a transaction it always rolls back", async () => {
    const { pool, calls, release } = scripted((text) =>
      text.startsWith("SELECT") ? { rows: [{ deleted: 5 }] } : { rows: [] },
    );
    expect(await createProblemReportRetention(pool).count(CUT)).toBe(5);
    expect(calls.map((c) => [c.on, c.text])).toEqual([
      ["client", "BEGIN"],
      ["client", PURGE_PROBLEM_REPORTS_SQL],
      ["client", "ROLLBACK"],
    ]);
    expect(release).toHaveBeenCalledWith(false);
  });

  it("rolls back and releases the connection when the count is refused", async () => {
    const { pool, calls, release } = scripted((text) =>
      text.startsWith("SELECT") ? dbError("ZD422") : { rows: [] },
    );
    await expect(createProblemReportRetention(pool).count(CUT)).rejects.toEqual(
      new ProblemReportRetentionError("invalid_cut"),
    );
    expect(calls.at(-1)?.text).toBe("ROLLBACK");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("turns errors into closed codes, never database text", async () => {
    const purge = (answer: Answer) =>
      createProblemReportRetention(scripted(answer).pool).purge(CUT);
    await expect(purge(() => dbError("ZD422"))).rejects.toEqual(
      new ProblemReportRetentionError("invalid_cut"),
    );
    const refused = await purge(() => dbError("42501")).catch((error: unknown) => error);
    expect(refused).toEqual(new ProblemReportRetentionError("purge_unavailable"));
    expect(JSON.stringify(refused) + String(refused)).not.toContain("synthetic");
    for (const rows of [
      [],
      [{ deleted: -1 }],
      [{ deleted: "2" }],
      [{ deleted: 1 }, { deleted: 1 }],
    ])
      await expect(purge(() => ({ rows }))).rejects.toEqual(
        new ProblemReportRetentionError("invalid_count"),
      );
  });

  it("refuses an invalid cut before any call", async () => {
    const { pool, calls } = scripted(() => ({ rows: [{ deleted: 0 }] }));
    const port = createProblemReportRetention(pool);
    await expect(port.purge(new Date(Number.NaN))).rejects.toEqual(
      new ProblemReportRetentionError("invalid_cut"),
    );
    await expect(port.count(new Date(Number.NaN))).rejects.toEqual(
      new ProblemReportRetentionError("invalid_cut"),
    );
    expect(calls).toEqual([]);
  });
});
