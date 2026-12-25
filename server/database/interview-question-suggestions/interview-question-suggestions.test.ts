// PROC-RAZGOVOR-SRV: the database port of the suggested conversation questions
// over a fake transaction. Every id, token and text is invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { WithActor } from "../index.ts";

import { createInterviewQuestionSuggestions } from "./index.ts";

const TOKEN = "izmisljeni-token-nastavnika-000000000000001";
const DOCUMENT = "izmisljeni-rad-0001";
const REQUEST = "00000000-0000-4000-8000-0000000005a1";
const ASSIGNMENT = "00000000-0000-4000-8000-0000000005b1";
const STUDENT = "00000000-0000-4000-8000-0000000005c1";
const HASH = "a".repeat(64);

type Rows = Record<string, unknown>[];
type Answer = (sql: string, values: readonly unknown[]) => Rows;

function port(answer: Answer) {
  const seen: { sql: string; values: readonly unknown[] }[] = [];
  const withActor: WithActor = async (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values: readonly unknown[] = []) {
        seen.push({ sql, values });
        const rows = answer(sql, values);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  return { suggestions: createInterviewQuestionSuggestions(withRefs(withActor)), seen };
}

const thrown = (code: string) => () => {
  throw Object.assign(new Error("izmišljeno"), { code });
};

describe("begin", () => {
  it("returns the reserved request", async () => {
    const { suggestions, seen } = port(() => [{ request_id: REQUEST, reason: null }]);
    expect(await suggestions.begin(TOKEN, DOCUMENT, "provider-test")).toEqual({
      status: "ok",
      requestId: REQUEST,
    });
    expect(seen[0]!.sql).toContain("assistant.begin_interview_suggestion($1, $2)");
    expect(seen[0]!.values).toEqual([DOCUMENT, "provider-test"]);
  });

  it("passes a missing provider on as null (the database's ai_disabled)", async () => {
    const { suggestions, seen } = port(() => [{ request_id: null, reason: "ai_disabled" }]);
    expect(await suggestions.begin(TOKEN, DOCUMENT, null)).toEqual({ status: "ai_disabled" });
    expect(seen[0]!.values).toEqual([DOCUMENT, null]);
  });

  it("maps the refusals and the errors", async () => {
    for (const [answer, status] of [
      [() => [{ request_id: null, reason: "ai_disabled" }], "ai_disabled"],
      [() => [{ request_id: null, reason: "budget_exceeded" }], "budget_exceeded"],
      [() => [{ request_id: REQUEST, reason: "budget_exceeded" }], "unavailable"],
      [() => [{ request_id: null, reason: "other" }], "unavailable"],
      [() => [{ request_id: "nije-uuid", reason: null }], "unavailable"],
      [() => [], "unavailable"],
      [thrown("ZD401"), "unauthenticated"],
      [thrown("ZD403"), "not_found"],
      [thrown("ZD422"), "unavailable"],
    ] as const) {
      const { suggestions } = port(answer as Answer);
      expect((await suggestions.begin(TOKEN, DOCUMENT, "provider-test")).status).toBe(status);
    }
  });
});

describe("submittedText", () => {
  const work = { assignment_id: ASSIGNMENT, student_id: STUDENT, state: "predano" };
  const live = { submitted: true, revision: "4" };
  const text = { outcome: "submitted", content_hash: HASH, body: "{}" };
  const answer =
    (over: { work?: Rows; before?: Rows; after?: Rows; text?: Rows } = {}): Answer =>
    (sql) => {
      if (sql.includes("teacher_work_get")) return over.work ?? [work];
      if (sql.includes("read_live_state")) return over.text ?? [text];
      return [];
    };

  it("reads the text of the live submission, checked before and after", async () => {
    let calls = 0;
    const { suggestions, seen } = port((sql, values) => {
      if (sql.includes("assignment_submissions")) {
        calls += 1;
        expect(values).toEqual([ASSIGNMENT, STUDENT]);
        return [live];
      }
      return answer()(sql, values);
    });
    expect(await suggestions.submittedText(TOKEN, DOCUMENT)).toEqual({
      status: "ok",
      revision: 4,
      body: "{}",
      hash: HASH,
    });
    expect(calls).toBe(2);
    // Nothing of the writing process is read: only these three functions.
    expect(seen.map((s) => s.sql.match(/FROM ([a-z_.]+)\(/)![1])).toEqual([
      "app.teacher_work_get",
      "app.assignment_submissions",
      "collaboration.read_live_state",
      "app.assignment_submissions",
    ]);
  });

  it("is not_submitted without a live submission or when it changed during the read", async () => {
    const cases: Answer[] = [
      answer({ work: [{ ...work, state: "nije_predano" }] }),
      (sql, v) =>
        sql.includes("assignment_submissions")
          ? [{ submitted: false, revision: "4" }]
          : answer()(sql, v),
      (sql, v) =>
        sql.includes("assignment_submissions")
          ? [live]
          : answer({ text: [{ ...text, outcome: "live" }] })(sql, v),
    ];
    let n = 0;
    cases.push((sql, v) => {
      if (!sql.includes("assignment_submissions")) return answer()(sql, v);
      n += 1;
      return n === 1 ? [live] : [{ submitted: true, revision: "5" }];
    });
    for (const c of cases) {
      const { suggestions } = port(c);
      expect((await suggestions.submittedText(TOKEN, DOCUMENT)).status).toBe("not_submitted");
    }
  });

  it("is not_found for a work the caller does not read, and unavailable for odd rows", async () => {
    expect(
      (await port(answer({ work: [] })).suggestions.submittedText(TOKEN, DOCUMENT)).status,
    ).toBe("not_found");
    expect((await port(thrown("ZD403")).suggestions.submittedText(TOKEN, DOCUMENT)).status).toBe(
      "not_found",
    );
    expect((await port(thrown("ZD401")).suggestions.submittedText(TOKEN, DOCUMENT)).status).toBe(
      "unauthenticated",
    );
    const odd: Answer = (sql, v) =>
      sql.includes("assignment_submissions")
        ? [live]
        : answer({ text: [{ ...text, content_hash: "kratko" }] })(sql, v);
    expect((await port(odd).suggestions.submittedText(TOKEN, DOCUMENT)).status).toBe("unavailable");
  });
});

describe("finish", () => {
  it("passes the amount as text and accepts only an end state", async () => {
    const { suggestions, seen } = port(() => [{ state: "settled" }]);
    expect(await suggestions.finish(TOKEN, REQUEST, true, 12n)).toEqual({ status: "ok" });
    expect(seen[0]!.values).toEqual([REQUEST, true, "12"]);
    const released = port(() => [{ state: "released" }]);
    expect(await released.suggestions.finish(TOKEN, REQUEST, false, null)).toEqual({
      status: "ok",
    });
    expect(released.seen[0]!.values).toEqual([REQUEST, false, null]);
    expect(
      (await port(() => [{ state: "reserved" }]).suggestions.finish(TOKEN, REQUEST, true, null))
        .status,
    ).toBe("unavailable");
    expect(
      (await port(thrown("ZD403")).suggestions.finish(TOKEN, REQUEST, true, null)).status,
    ).toBe("not_found");
  });
});
