// POST-SRV-PREDLOSCI-KOMENTARA: the port of a teacher's feedback snippets, over a fake
// transaction. Who may is the database's (351-feedback-snippet.sql); here: what reaches it and
// how its answers map. Invented values only.
import { describe, expect, it, vi } from "vitest";

import type { WithActor } from "../index.ts";

import { createFeedbackSnippets, snippetOf } from "./feedback-snippets.ts";

const TOKEN = "T".repeat(43);
const ID = "6f1d2c3a-4b5e-4f60-8a7b-9c0d1e2f3a4b";
const COURSE = "00000000-0000-4000-8000-0000000000c1";
const AT = new Date("2026-12-12T09:00:00.000Z");
const ROW = {
  id: ID,
  body: "Dobra struktura rada.",
  sharedCourseId: null,
  mine: true,
  createdAt: AT,
  updatedAt: AT,
};
const SNIPPET = {
  id: ID,
  text: "Dobra struktura rada.",
  sharedCourseId: null,
  mine: true,
  createdAt: "2026-12-12T09:00:00.000Z",
  updatedAt: "2026-12-12T09:00:00.000Z",
};
const failure = (code: string) => Object.assign(new Error(code), { code });

function fake(answer: object[] | Error) {
  const query = vi.fn(async (sql: string, values?: readonly unknown[]) => {
    void sql;
    void values;
    if (answer instanceof Error) throw answer;
    return { rows: answer, rowCount: answer.length };
  });
  const withActor = vi.fn((token: string, run: Parameters<WithActor>[1]) => {
    expect(token).toBe(TOKEN);
    return run({ query } as never);
  }) as unknown as WithActor;
  return { query, snippets: createFeedbackSnippets(withActor) };
}

describe("snippetOf", () => {
  it("takes a row of the functions' shape", () => {
    expect(snippetOf(ROW)).toEqual(SNIPPET);
    expect(snippetOf({ ...ROW, sharedCourseId: COURSE, mine: false })).toEqual({
      ...SNIPPET,
      sharedCourseId: COURSE,
      mine: false,
    });
  });

  it.each([
    ["no row", undefined],
    ["a malformed id", { ...ROW, id: "nije-uuid" }],
    ["an empty text", { ...ROW, body: "" }],
    ["a malformed course", { ...ROW, sharedCourseId: "K1" }],
    ["mine as text", { ...ROW, mine: "true" }],
    ["an instant as text", { ...ROW, createdAt: "2026-12-12" }],
    ["an invalid instant", { ...ROW, updatedAt: new Date(Number.NaN) }],
  ])("throws on %s", (_name, row) => {
    expect(() => snippetOf(row as never)).toThrow("feedbackSnippets");
  });
});

describe("createFeedbackSnippets", () => {
  it("lists through the list function only", async () => {
    const { query, snippets } = fake([ROW, { ...ROW, mine: false, sharedCourseId: COURSE }]);
    expect(await snippets.list(TOKEN)).toEqual({
      status: "listed",
      snippets: [SNIPPET, { ...SNIPPET, mine: false, sharedCourseId: COURSE }],
    });
    expect(query).toHaveBeenCalledWith(expect.stringContaining("institution.feedback_snippets()"));
  });

  it("adds with the text and the course, null when absent", async () => {
    const { query, snippets } = fake([ROW]);
    expect(await snippets.create(TOKEN, { text: "Dobra struktura rada." })).toEqual({
      status: "created",
      snippet: SNIPPET,
    });
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining("create_feedback_snippet"), [
      "Dobra struktura rada.",
      null,
    ]);
    await snippets.create(TOKEN, { text: "Tekst.", sharedCourseId: COURSE });
    expect(query).toHaveBeenLastCalledWith(expect.any(String), ["Tekst.", COURSE]);
  });

  it("changes and removes by id", async () => {
    const { query, snippets } = fake([ROW]);
    expect(await snippets.update(TOKEN, ID, { text: "Tekst.", sharedCourseId: null })).toEqual({
      status: "updated",
      snippet: SNIPPET,
    });
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining("update_feedback_snippet"), [
      ID,
      "Tekst.",
      null,
    ]);
    expect(await snippets.remove(TOKEN, ID)).toEqual({ status: "deleted" });
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining("delete_feedback_snippet"), [
      ID,
    ]);
  });

  it("maps the refusals of each call", async () => {
    expect(await fake(failure("ZD401")).snippets.list(TOKEN)).toEqual({ status: "unauthorized" });
    expect(await fake(failure("ZD403")).snippets.list(TOKEN)).toEqual({ status: "forbidden" });
    const input = { text: "Tekst." };
    expect(await fake(failure("ZD403")).snippets.create(TOKEN, input)).toEqual({
      status: "forbidden",
    });
    expect(await fake(failure("ZD409")).snippets.create(TOKEN, input)).toEqual({
      status: "limit_reached",
    });
    expect(await fake(failure("ZD422")).snippets.create(TOKEN, input)).toEqual({
      status: "invalid_input",
    });
    expect(await fake(failure("ZD403")).snippets.update(TOKEN, ID, input)).toEqual({
      status: "not_found",
    });
    expect(await fake(failure("ZD422")).snippets.update(TOKEN, ID, input)).toEqual({
      status: "invalid_input",
    });
    expect(await fake(failure("ZD403")).snippets.remove(TOKEN, ID)).toEqual({
      status: "not_found",
    });
    expect(await fake(failure("ZD401")).snippets.remove(TOKEN, ID)).toEqual({
      status: "unauthorized",
    });
  });

  it("throws any other failure and an answer of another shape", async () => {
    await expect(fake(failure("57014")).snippets.list(TOKEN)).rejects.toThrow("57014");
    await expect(fake(failure("ZD409")).snippets.update(TOKEN, ID, { text: "x" })).rejects.toThrow(
      "ZD409",
    );
    await expect(fake([]).snippets.create(TOKEN, { text: "x" })).rejects.toThrow("one row");
    await expect(fake([ROW, ROW]).snippets.update(TOKEN, ID, { text: "x" })).rejects.toThrow(
      "one row",
    );
    await expect(fake([{ ...ROW, mine: null }]).snippets.list(TOKEN)).rejects.toThrow("malformed");
  });
});
