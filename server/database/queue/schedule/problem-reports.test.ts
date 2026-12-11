// PIL-PRIJAVA-PROBLEMA-SRV: the problem reports' retention adapter over a
// scripted connection. The function itself is tested on PostgreSQL in
// db/main/tests/340-problem-report-context-retention.sql.
import { describe, expect, it } from "vitest";

import type { RetentionClient } from "./ended-sessions.ts";
import { createProblemReportsPurge } from "./problem-reports.ts";
import {
  createJobSchedule,
  effectiveMode,
  ScheduledJobError,
  type ScheduledRun,
  type ScheduleQueue,
} from "./schedule.ts";

const CUT = new Date("2026-06-14T00:00:00.000Z");
const SQL = "SELECT identity.purge_problem_reports($1::timestamptz) AS deleted";
const dbError = (code: string) => Object.assign(new Error("synthetic database text"), { code });

function scripted(answer: (text: string) => { rows: Record<string, unknown>[] } | Error) {
  const calls: Array<{ text: string; values: readonly unknown[] | undefined }> = [];
  const client: RetentionClient = {
    async query(text, values) {
      calls.push({ text, values });
      const result = answer(text);
      if (result instanceof Error) throw result;
      return result;
    },
  };
  return { client, calls };
}

describe("createProblemReportsPurge", () => {
  it("purges through identity.purge_problem_reports with the cut and returns the count", async () => {
    const { client, calls } = scripted(() => ({ rows: [{ deleted: 2 }] }));
    expect(await createProblemReportsPurge(client).purge(CUT)).toBe(2);
    expect(calls).toEqual([{ text: SQL, values: ["2026-06-14T00:00:00.000Z"] }]);
  });

  it("counts with the same call inside a transaction it always rolls back", async () => {
    const { client, calls } = scripted((text) =>
      text.startsWith("SELECT") ? { rows: [{ deleted: 5 }] } : { rows: [] },
    );
    expect(await createProblemReportsPurge(client).count(CUT)).toBe(5);
    expect(calls.map((c) => c.text)).toEqual(["BEGIN", SQL, "ROLLBACK"]);
  });

  it("turns errors into closed codes, never database text", async () => {
    const refusal = (code: string) =>
      createProblemReportsPurge(scripted(() => dbError(code)).client).purge(CUT);
    await expect(refusal("ZD422")).rejects.toEqual(new ScheduledJobError("invalid_cut"));
    await expect(refusal("42501")).rejects.toEqual(new ScheduledJobError("purge_unavailable"));
    const odd = scripted(() => ({ rows: [{ deleted: -1 }] }));
    await expect(createProblemReportsPurge(odd.client).purge(CUT)).rejects.toEqual(
      new ScheduledJobError("invalid_count"),
    );
  });

  it("refuses an invalid cut before any call", async () => {
    const { client, calls } = scripted(() => ({ rows: [{ deleted: 0 }] }));
    await expect(createProblemReportsPurge(client).purge(new Date(Number.NaN))).rejects.toEqual(
      new ScheduledJobError("invalid_cut"),
    );
    expect(calls).toEqual([]);
  });
});

/** A queue that takes each slot once and runs the handler on it. */
function scheduleQueue(): ScheduleQueue {
  const waiting: Array<{ name: string; body: Record<string, string> }> = [];
  return {
    async enqueue(name, input) {
      waiting.push({ name, body: input as Record<string, string> });
      return "queued";
    },
    async runOnce(name, handler) {
      const index = waiting.findIndex((j) => j.name === name);
      if (index < 0) return { status: "idle" };
      const [job] = waiting.splice(index, 1);
      const result = await handler(job!.body, new AbortController().signal);
      return result.ok ? { status: "completed" } : { status: "failed", code: result.code };
    },
  };
}

describe("purge_problem_reports on the schedule (owner decision of 11 Dec 2026)", () => {
  it("executes, and only when it asks to", () => {
    expect(effectiveMode({ name: "purge_problem_reports", mode: "execute" })).toBe("execute");
    expect(effectiveMode({ name: "purge_problem_reports", mode: "dry-run" })).toBe("dry-run");
  });

  it("purges through the retention function with the slot's cut and records its count", async () => {
    const { client, calls } = scripted(() => ({ rows: [{ deleted: 3 }] }));
    const port = createProblemReportsPurge(client);
    const runs: ScheduledRun[] = [];
    const schedule = createJobSchedule({ onRun: (run) => runs.push(run) });
    const cut = (slot: Date) => new Date(slot.getTime() - 180 * 86_400_000);
    schedule.registerScheduledJob({
      name: "purge_problem_reports",
      mode: "execute",
      everyMs: 86_400_000,
      candidates: (slot) => port.count(cut(slot)),
      execute: (slot) => port.purge(cut(slot)),
    });

    await schedule.run(scheduleQueue(), new Date("2026-12-11T10:15:00.000Z"));

    expect(calls).toEqual([{ text: SQL, values: ["2026-06-14T00:00:00.000Z"] }]);
    expect(runs).toEqual([
      {
        name: "purge_problem_reports",
        mode: "execute",
        slot: "2026-12-11T00:00:00.000Z",
        count: 3,
      },
    ]);
  });
});
