// The port of the live defence of a work (STUDIO-15-SRV) over a scripted
// transaction: the SQL and parameters each call sends, the mapping of rows,
// and the closed statuses for database errors and rows of an unexpected shape.
// The database itself is db/main/tests/384-work-defence.sql. All values are invented.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createWorkDefence, type DefenceAct } from "./index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

const ANCHOR = {
  nodeId: "0f0e0d0c-0b0a-4000-8000-000000000001",
  quote: "120 studenata",
  prefix: "uzorak od ",
  suffix: " iz",
  startHint: 10,
  endHint: 23,
};

/** A withActor that answers `rows`, or throws `error`; it records each statement. */
function scripted(rows: Record<string, unknown>[], error?: unknown) {
  const calls: { text: string; values: readonly unknown[] }[] = [];
  const tokens: unknown[] = [];
  const withActor = (async (token, fn) => {
    tokens.push(token);
    return fn({
      query: async (text: string, values: readonly unknown[] = []) => {
        calls.push({ text, values });
        if (error !== undefined) throw error;
        return { rows, rowCount: rows.length };
      },
    } as never);
  }) as WithActor;
  return { port: createWorkDefence(withRefs(withActor)), calls, tokens };
}
const dbError = (code: string) => Object.assign(new Error("izmišljena greška"), { code });
const OPEN: DefenceAct = {
  round: 1,
  after: 0,
  kind: "open",
  body: "Koga uzorak ne obuhvaća?",
  anchor: ANCHOR,
  feedback: null,
};
const CONCLUDE: DefenceAct = {
  round: 1,
  after: 6,
  kind: "conclude",
  body: null,
  anchor: null,
  feedback: "Izmišljena povratna informacija.",
};
const EVENT = {
  round: 1,
  step: 1,
  kind: "open",
  body: "Prvo?",
  anchor: ANCHOR,
  feedback: null,
  own: true,
};

describe("createWorkDefence", () => {
  it("writes a step through act_in_work_defence with the anchor as JSON", async () => {
    const { port, calls, tokens } = scripted([{ round: 1, step: 1, revision: 1 }]);
    await expect(port.act("izmisljeni-token", "doc-a", OPEN)).resolves.toEqual({
      status: "written",
      round: 1,
      step: 1,
      revision: 1,
    });
    expect(tokens).toEqual(["izmisljeni-token"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.text).toContain(
      "collaboration.act_in_work_defence($1, $2, $3, $4, $5, $6::jsonb, $7)",
    );
    expect(calls[0]!.values).toEqual([
      "doc-a",
      1,
      0,
      "open",
      "Koga uzorak ne obuhvaća?",
      JSON.stringify(ANCHOR),
      null,
    ]);
  });

  it("sends a null anchor and body for a close, with its feedback", async () => {
    const { port, calls } = scripted([{ round: 1, step: 7, revision: 7 }]);
    await port.act("t", "doc-a", CONCLUDE);
    expect(calls[0]!.values).toEqual([
      "doc-a",
      1,
      6,
      "conclude",
      null,
      null,
      "Izmišljena povratna informacija.",
    ]);
  });

  it("accepts counts that arrive as decimal strings (bigint revision)", async () => {
    const { port } = scripted([{ round: 2, step: 3, revision: "12" }]);
    await expect(port.act("t", "doc-a", OPEN)).resolves.toEqual({
      status: "written",
      round: 2,
      step: 3,
      revision: 12,
    });
  });

  it("reads the steps in the order the RPC gives them", async () => {
    const { port, calls, tokens } = scripted([
      EVENT,
      {
        round: 1,
        step: "2",
        kind: "reply",
        body: "Drugo?",
        anchor: ANCHOR,
        feedback: null,
        own: false,
      },
      { round: 1, step: 3, kind: "conclude", body: null, anchor: null, feedback: "F", own: true },
    ]);
    await expect(port.read("tok", "doc-a")).resolves.toEqual({
      status: "ok",
      events: [
        EVENT,
        {
          round: 1,
          step: 2,
          kind: "reply",
          body: "Drugo?",
          anchor: ANCHOR,
          feedback: null,
          own: false,
        },
        { round: 1, step: 3, kind: "conclude", body: null, anchor: null, feedback: "F", own: true },
      ],
    });
    expect(tokens).toEqual(["tok"]);
    expect(calls[0]!.text).toContain("collaboration.read_work_defence($1)");
    expect(calls[0]!.values).toEqual(["doc-a"]);
  });

  it("reads no steps as an empty list", async () => {
    const { port } = scripted([]);
    await expect(port.read("t", "doc-a")).resolves.toEqual({ status: "ok", events: [] });
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
    ["ZD409", "conflict"],
    ["ZD422", "invalid"],
    ["42501", "unavailable"],
    ["XX000", "unavailable"],
  ])("maps the database code %s to %s, on both calls", async (code, status) => {
    const { port } = scripted([], dbError(code));
    await expect(port.act("t", "doc-a", OPEN)).resolves.toEqual({ status });
    await expect(port.read("t", "doc-a")).resolves.toEqual({ status });
  });

  it("answers unavailable for an error without a code", async () => {
    const { port } = scripted([], new Error("izmišljeno"));
    await expect(port.read("t", "doc-a")).resolves.toEqual({ status: "unavailable" });
  });

  it("answers unavailable for an error whose code getter throws", async () => {
    const hostile = {
      get code(): never {
        throw new Error("izmišljeno");
      },
    };
    const { port } = scripted([], hostile);
    await expect(port.read("t", "doc-a")).resolves.toEqual({ status: "unavailable" });
    await expect(port.act("t", "doc-a", OPEN)).resolves.toEqual({ status: "unavailable" });
  });

  it.each<[string, Record<string, unknown>[]]>([
    ["no row", []],
    [
      "two rows",
      [
        { round: 1, step: 1, revision: 1 },
        { round: 1, step: 1, revision: 1 },
      ],
    ],
    ["a negative step", [{ round: 1, step: -1, revision: 1 }]],
    ["a fractional round", [{ round: 1.5, step: 1, revision: 1 }]],
    ["a revision that is no number", [{ round: 1, step: 1, revision: "abc" }]],
    ["a missing revision", [{ round: 1, step: 1 }]],
  ])("answers unavailable for a write that returns %s", async (_why, rows) => {
    const { port } = scripted(rows);
    await expect(port.act("t", "doc-a", OPEN)).resolves.toEqual({ status: "unavailable" });
  });

  it.each<[string, Record<string, unknown>]>([
    ["a kind that is none of the six", { ...EVENT, kind: "ask" }],
    ["no kind", { ...EVENT, kind: undefined }],
    ["an anchor that is a list", { ...EVENT, anchor: [] }],
    ["an anchor that is text", { ...EVENT, anchor: "x" }],
    ["a body that is no text", { ...EVENT, body: 1 }],
    ["a feedback that is no text", { ...EVENT, feedback: 1 }],
    ["an own that is no boolean", { ...EVENT, own: "true" }],
    ["a round that is no number", { ...EVENT, round: "x" }],
    ["a step that is unsafe", { ...EVENT, step: Number.MAX_SAFE_INTEGER + 1 }],
  ])("answers unavailable for a listed row with %s", async (_why, row) => {
    const { port } = scripted([EVENT, row]);
    await expect(port.read("t", "doc-a")).resolves.toEqual({ status: "unavailable" });
  });
});
