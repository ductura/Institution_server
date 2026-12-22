// The port of the mentor's questions for the defence (SRV-PREDANO-2) over a
// scripted transaction: the SQL and parameters each call sends, the mapping of
// rows, and the closed statuses for database errors and rows of an unexpected
// shape. The database itself is db/main/tests/357-teacher-defence-question.sql.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createTeacherDefenceQuestions } from "./index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

const QUESTION = "4b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d11";
const AT = new Date("2026-12-13T09:00:00.000Z");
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
  return { port: createTeacherDefenceQuestions(withRefs(withActor)), calls, tokens };
}
const dbError = (code: string) => Object.assign(new Error("izmišljena greška"), { code });

describe("createTeacherDefenceQuestions", () => {
  it("writes a question through create_defence_question with the anchor as JSON", async () => {
    const { port, calls, tokens } = scripted([{ id: QUESTION, createdAt: AT }]);
    await expect(
      port.create("izmisljeni-token", "doc-a", "Koga uzorak ne obuhvaća?", ANCHOR),
    ).resolves.toEqual({
      status: "created",
      id: QUESTION,
      createdAt: "2026-12-13T09:00:00.000Z",
    });
    expect(tokens).toEqual(["izmisljeni-token"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.text).toContain("collaboration.create_defence_question($1, $2, $3::jsonb)");
    expect(calls[0]!.values).toEqual(["doc-a", "Koga uzorak ne obuhvaća?", JSON.stringify(ANCHOR)]);
  });

  it("writes a question with a request key through create_defence_question_with_key", async () => {
    const key = "0b6e1d52-3c47-4f8a-9d10-5e2f7a8b9c0d";
    const { port, calls } = scripted([{ id: QUESTION, createdAt: AT }]);
    await expect(port.create("t", "doc-a", "Cijeli rad?", null, key)).resolves.toMatchObject({
      status: "created",
      id: QUESTION,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.text).toContain("collaboration.create_defence_question_with_key(");
    expect(calls[0]!.values).toEqual(["doc-a", key, "Cijeli rad?", null]);
    const used = scripted([], dbError("ZD409"));
    await expect(used.port.create("t", "doc-a", "Drugo?", null, key)).resolves.toEqual({
      status: "invalid",
    });
  });

  it("sends a null anchor for a question on the whole work", async () => {
    const { port, calls } = scripted([{ id: QUESTION, createdAt: AT }]);
    await port.create("t", "doc-a", "Cijeli rad?", null);
    expect(calls[0]!.values).toEqual(["doc-a", "Cijeli rad?", null]);
  });

  it("lists the caller's questions in the order the RPC gives them", async () => {
    const later = new Date("2026-12-13T09:05:00.000Z");
    const { port, calls } = scripted([
      { questionId: QUESTION, body: "Prvo?", anchor: ANCHOR, createdAt: AT },
      {
        questionId: "4b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d12",
        body: "Drugo?",
        anchor: null,
        createdAt: later,
      },
    ]);
    await expect(port.list("t", "doc-a")).resolves.toEqual({
      status: "ok",
      items: [
        {
          questionId: QUESTION,
          body: "Prvo?",
          anchor: ANCHOR,
          createdAt: "2026-12-13T09:00:00.000Z",
        },
        {
          questionId: "4b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d12",
          body: "Drugo?",
          anchor: null,
          createdAt: "2026-12-13T09:05:00.000Z",
        },
      ],
    });
    expect(calls[0]!.text).toContain("collaboration.list_defence_questions($1)");
    expect(calls[0]!.values).toEqual(["doc-a"]);
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
    ["ZD422", "invalid"],
    ["42501", "unavailable"],
    ["XX000", "unavailable"],
  ])("maps the database code %s to %s, on both calls", async (code, status) => {
    const { port } = scripted([], dbError(code));
    await expect(port.create("t", "doc-a", "Pitanje?", null)).resolves.toEqual({ status });
    await expect(port.list("t", "doc-a")).resolves.toEqual({ status });
  });

  it("answers unavailable for an error whose code getter throws", async () => {
    const hostile = {
      get code(): never {
        throw new Error("izmišljeno");
      },
    };
    const { port } = scripted([], hostile);
    await expect(port.list("t", "doc-a")).resolves.toEqual({ status: "unavailable" });
  });

  it.each<[string, Record<string, unknown>[]]>([
    ["no row", []],
    [
      "two rows",
      [
        { id: QUESTION, createdAt: AT },
        { id: QUESTION, createdAt: AT },
      ],
    ],
    ["an id that is no uuid", [{ id: "x", createdAt: AT }]],
    ["a time that is no date", [{ id: QUESTION, createdAt: "2026-12-13" }]],
  ])("answers unavailable for a write that returns %s", async (_why, rows) => {
    const { port } = scripted(rows);
    await expect(port.create("t", "doc-a", "Pitanje?", null)).resolves.toEqual({
      status: "unavailable",
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ["an anchor that is a list", { questionId: QUESTION, body: "P?", anchor: [], createdAt: AT }],
    ["an anchor that is text", { questionId: QUESTION, body: "P?", anchor: "x", createdAt: AT }],
    ["a body that is no text", { questionId: QUESTION, body: 1, anchor: null, createdAt: AT }],
    ["an id that is no uuid", { questionId: "x", body: "P?", anchor: null, createdAt: AT }],
    [
      "an invalid date",
      { questionId: QUESTION, body: "P?", anchor: null, createdAt: new Date(Number.NaN) },
    ],
  ])("answers unavailable for a listed row with %s", async (_why, row) => {
    const { port } = scripted([row]);
    await expect(port.list("t", "doc-a")).resolves.toEqual({ status: "unavailable" });
  });
});
