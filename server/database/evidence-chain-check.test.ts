import { describe, expect, it, vi } from "vitest";

import { createEvidenceChainCheck, createLogsChainCheck } from "./evidence-chain-check.ts";

const SLOT = new Date("2026-12-04T00:00:00.000Z");
const answer = (rows: unknown[]) => ({
  query: vi.fn(async (_text: string, _values: unknown[]): Promise<unknown> => ({ rows })),
});

describe("createEvidenceChainCheck", () => {
  it("calls the worker's function with the slot and reads the count", async () => {
    const db = answer([{ problems: "4" }]);
    expect(await createEvidenceChainCheck(db).record(SLOT)).toEqual({
      status: "checked",
      problems: 4,
    });
    expect(db.query).toHaveBeenCalledWith(
      "SELECT app.worker_record_chain_check($1::timestamptz)::text AS problems",
      [SLOT.toISOString()],
    );
  });

  it("refuses a slot that is not a date without asking the database", async () => {
    const db = answer([{ problems: "0" }]);
    for (const slot of [new Date(Number.NaN), "2026-12-04" as unknown as Date]) {
      expect(await createEvidenceChainCheck(db).record(slot)).toEqual({
        status: "unavailable",
        reason: "request_invalid",
      });
    }
    expect(db.query).not.toHaveBeenCalled();
  });

  it("answers a closed code for an error, never the driver's text", async () => {
    const db = { query: vi.fn().mockRejectedValue(new Error("postgres://user:secret@host")) };
    const result = await createEvidenceChainCheck(db).record(SLOT);
    expect(result).toEqual({ status: "unavailable", reason: "database_error" });
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("refuses a malformed answer", async () => {
    for (const rows of [
      [],
      [{ problems: "1" }, { problems: "2" }],
      [{ problems: "-1" }],
      [{ problems: "1", extra: 1 }],
      [{ problems: null }],
    ]) {
      expect(await createEvidenceChainCheck(answer(rows)).record(SLOT)).toEqual({
        status: "unavailable",
        reason: "row_malformed",
      });
    }
  });
});

describe("createLogsChainCheck", () => {
  it("counts the breaks of the chain and the separation problems", async () => {
    const db = answer([{ chain: "2", separation: "0" }]);
    expect(await createLogsChainCheck(db).check()).toEqual({
      status: "checked",
      chain: 2,
      separation: 0,
    });
    const sql = String(db.query.mock.calls[0]?.[0]);
    expect(sql).toContain("public.log_chain_verify()");
    expect(sql).toContain("public.log_owner_separation_problems()");
  });

  it("answers closed codes for an error and a malformed answer", async () => {
    const failing = { query: vi.fn().mockRejectedValue(new Error("x")) };
    expect(await createLogsChainCheck(failing).check()).toEqual({
      status: "unavailable",
      reason: "database_error",
    });
    expect(await createLogsChainCheck(answer([{ chain: "x", separation: "0" }])).check()).toEqual({
      status: "unavailable",
      reason: "row_malformed",
    });
  });
});
