// The switch port of FUN-ASISTENT-POVRATNA-SRV2 over a scripted transaction:
// the SQL and parameters it sends, the mapping of rows, and the closed
// statuses for database errors and rows of an unexpected shape. The database
// itself is covered by db/main/tests/303-assistant-practice-feedback.sql and
// the route's pg integration test. Every id is invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createPracticeFeedbackSwitchPort } from "./practice-feedback.ts";

const ASSIGNMENT = "7b6c5d4e-3f2a-4b1c-8d9e-0a1b2c3d4e05";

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
  return { port: createPracticeFeedbackSwitchPort(withActor), calls };
}
const dbError = (code: string) => Object.assign(new Error("izmišljena greška"), { code });

describe("createPracticeFeedbackSwitchPort", () => {
  it("reads the switch of a practice assignment with its id only", async () => {
    const run = scripted([{ isPractice: true, enabled: false }]);
    expect(await run.port.read("t", ASSIGNMENT)).toEqual({ status: "read", enabled: false });
    expect(run.calls).toEqual([
      {
        text: 'SELECT is_practice AS "isPractice", enabled FROM app.assignment_practice_feedback_read($1::uuid)',
        values: [ASSIGNMENT],
      },
    ]);
    const on = scripted([{ isPractice: true, enabled: true }]);
    expect(await on.port.read("t", ASSIGNMENT)).toEqual({ status: "read", enabled: true });
  });

  it("reads an assignment that is not a practice one as invalid_input", async () => {
    const run = scripted([{ isPractice: false, enabled: false }]);
    expect(await run.port.read("t", ASSIGNMENT)).toEqual({ status: "invalid_input" });
  });

  it("sets the switch with the id and the value and returns the state in force", async () => {
    for (const enabled of [true, false]) {
      const run = scripted([{ enabled }]);
      expect(await run.port.set("t", ASSIGNMENT, enabled)).toEqual({ status: "read", enabled });
      expect(run.calls).toEqual([
        {
          text: "SELECT enabled FROM app.assignment_practice_feedback_switch($1::uuid, $2::boolean)",
          values: [ASSIGNMENT, enabled],
        },
      ]);
    }
  });

  it("never sends an id that is not a lowercase uuid", async () => {
    for (const id of ["", "nije-uuid", ASSIGNMENT.toUpperCase(), `${ASSIGNMENT} `]) {
      const read = scripted([{ isPractice: true, enabled: true }]);
      expect(await read.port.read("t", id)).toEqual({ status: "not_found" });
      expect(read.calls).toEqual([]);
      const set = scripted([{ enabled: true }]);
      expect(await set.port.set("t", id, true)).toEqual({ status: "not_found" });
      expect(set.calls).toEqual([]);
    }
  });

  it("maps ZD401, ZD403 and ZD422 to closed statuses and throws any other error", async () => {
    const cases = [
      ["ZD401", "unauthorized"],
      ["ZD403", "not_found"],
      ["ZD422", "invalid_input"],
    ] as const;
    for (const [code, status] of cases) {
      expect(await scripted([], dbError(code)).port.read("t", ASSIGNMENT)).toEqual({ status });
      expect(await scripted([], dbError(code)).port.set("t", ASSIGNMENT, true)).toEqual({
        status,
      });
    }
    await expect(scripted([], dbError("23505")).port.read("t", ASSIGNMENT)).rejects.toThrow();
    await expect(scripted([], dbError("XX000")).port.set("t", ASSIGNMENT, true)).rejects.toThrow();
  });

  it("throws on a row it cannot vouch for, so the route answers 503", async () => {
    for (const rows of [
      [],
      [{ isPractice: "true", enabled: true }],
      [{ isPractice: true, enabled: null }],
      [
        { isPractice: true, enabled: true },
        { isPractice: true, enabled: true },
      ],
    ]) {
      await expect(scripted(rows).port.read("t", ASSIGNMENT)).rejects.toThrow();
    }
    for (const rows of [[], [{ enabled: false }], [{ enabled: "true" }]]) {
      await expect(scripted(rows).port.set("t", ASSIGNMENT, true)).rejects.toThrow();
    }
  });
});
