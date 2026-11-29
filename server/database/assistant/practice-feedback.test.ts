// The port of FUN-ASISTENT-POVRATNA-SRV over a scripted transaction: the SQL
// and parameter it sends, the mapping of rows, and the closed statuses for
// database errors and rows of an unexpected shape. The database itself is
// covered by db/main/tests/303-assistant-practice-feedback.sql and the route's
// pg integration test. Every id is invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createPracticeFeedbackPort } from "./practice-feedback.ts";

const ASSIGNMENT = "7b6c5d4e-3f2a-4b1c-8d9e-0a1b2c3d4e04";

function scripted(rows: Record<string, unknown>[], error?: unknown) {
  const calls: { text: string; values: readonly unknown[] }[] = [];
  const withActor = (async (_token, fn) =>
    fn({
      query: async (text: string, values: readonly unknown[] = []) => {
        calls.push({ text, values });
        if (error !== undefined) throw error;
        return { rows, rowCount: rows.length };
      },
    } as never)) as WithActor;
  return { port: createPracticeFeedbackPort(withActor), calls };
}
const dbError = (code: string) => Object.assign(new Error("izmišljena greška"), { code });

describe("createPracticeFeedbackPort", () => {
  it("reads the availability of the assignment with its id only", async () => {
    const run = scripted([{ outcome: "found", available: true }]);
    expect(await run.port.available("t", ASSIGNMENT)).toEqual({ status: "read", available: true });
    expect(run.calls).toEqual([
      {
        text: "SELECT outcome, available FROM app.my_practice_feedback_available($1::uuid)",
        values: [ASSIGNMENT],
      },
    ]);
    const off = scripted([{ outcome: "found", available: false }]);
    expect(await off.port.available("t", ASSIGNMENT)).toEqual({ status: "read", available: false });
  });

  it("not_found from the database is not_found", async () => {
    const run = scripted([{ outcome: "not_found", available: null }]);
    expect(await run.port.available("t", ASSIGNMENT)).toEqual({ status: "not_found" });
  });

  it("never sends an id that is not a lowercase uuid", async () => {
    for (const id of ["", "nije-uuid", ASSIGNMENT.toUpperCase(), `${ASSIGNMENT} `]) {
      const run = scripted([{ outcome: "found", available: true }]);
      expect(await run.port.available("t", id)).toEqual({ status: "not_found" });
      expect(run.calls).toEqual([]);
    }
  });

  it("ZD401 is unauthorized; any other error is thrown", async () => {
    expect(await scripted([], dbError("ZD401")).port.available("t", ASSIGNMENT)).toEqual({
      status: "unauthorized",
    });
    for (const code of ["ZD403", "ZD422", "57014"]) {
      await expect(scripted([], dbError(code)).port.available("t", ASSIGNMENT)).rejects.toThrow();
    }
  });

  it("a row it cannot vouch for throws", async () => {
    for (const rows of [
      [],
      [
        { outcome: "found", available: true },
        { outcome: "found", available: true },
      ],
      [{ outcome: "found", available: null }],
      [{ outcome: "found", available: "true" }],
      [{ outcome: "not_found", available: false }],
      [{ outcome: "other", available: true }],
    ]) {
      await expect(scripted(rows).port.available("t", ASSIGNMENT)).rejects.toThrow(
        "Invalid practice feedback response",
      );
    }
  });
});
