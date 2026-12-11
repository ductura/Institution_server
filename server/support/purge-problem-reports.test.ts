// PIL-PRIJAVA-PROBLEMA-SRV: the problem reports job over an in-memory port.
// That the schedule executes it (its name is on EXECUTE_ALLOWED) is tested in
// server/database/queue/schedule/problem-reports.test.ts; this area does not
// import the queue folder (registry-boundary.test.ts).
import { describe, expect, it, vi } from "vitest";

import {
  PROBLEM_REPORT_RETENTION_DAYS,
  problemReportsCut,
  PURGE_PROBLEM_REPORTS_EVERY_MS,
  PURGE_PROBLEM_REPORTS_JOB,
  purgeProblemReportsJob,
  registerPurgeProblemReports,
  type PurgeProblemReportsJob,
} from "./purge-problem-reports.ts";

function port() {
  return { purge: vi.fn(async (_before: Date) => 2), count: vi.fn(async (_before: Date) => 5) };
}

const SLOT = new Date("2026-12-11T00:00:00.000Z");
const SIGNAL = new AbortController().signal;

describe("purge_problem_reports", () => {
  it("runs once a day under its own name and asks to execute", () => {
    const definition = purgeProblemReportsJob(port());
    expect(definition).toMatchObject({
      name: "purge_problem_reports",
      mode: "execute",
      everyMs: 86_400_000,
    });
    expect(PURGE_PROBLEM_REPORTS_JOB).toBe("purge_problem_reports");
    expect(PURGE_PROBLEM_REPORTS_EVERY_MS).toBe(86_400_000);
    expect(Object.isFrozen(definition)).toBe(true);
  });

  it("keeps a report 180 days: the cut is the slot's start minus 180 days", () => {
    expect(PROBLEM_REPORT_RETENTION_DAYS).toBe(180);
    expect(problemReportsCut(SLOT).toISOString()).toBe("2026-06-14T00:00:00.000Z");
  });

  it("executes through purge and counts through count, both with the slot's cut", async () => {
    const p = port();
    const definition = purgeProblemReportsJob(p);
    expect(await definition.candidates(SLOT, SIGNAL)).toBe(5);
    expect(p.purge).not.toHaveBeenCalled();
    expect(await definition.execute(SLOT, SIGNAL)).toBe(2);
    expect(p.count).toHaveBeenCalledTimes(1);
    expect(p.purge.mock.calls[0]?.[0].toISOString()).toBe("2026-06-14T00:00:00.000Z");
    expect(p.count.mock.calls[0]?.[0].toISOString()).toBe("2026-06-14T00:00:00.000Z");
  });

  it("passes a port failure through unchanged", async () => {
    const failure = new Error("purge_unavailable");
    const definition = purgeProblemReportsJob({
      purge: async () => Promise.reject(failure),
      count: async () => 0,
    });
    await expect(definition.execute(SLOT, SIGNAL)).rejects.toBe(failure);
  });

  it("registers itself once through the function the schedule passes", () => {
    const registered: PurgeProblemReportsJob[] = [];
    registerPurgeProblemReports((definition) => registered.push(definition), port());
    expect(registered).toHaveLength(1);
    expect(registered[0]?.name).toBe(PURGE_PROBLEM_REPORTS_JOB);
  });
});
