import { readFileSync } from "node:fs";

import { expect, it, vi } from "vitest";

import { dailyWordTarget, wordsHistory } from "../../domain/index.ts";

import type { WithActor } from "../index.ts";

import { createWritingPaceReader } from "./index.ts";

const token = "D".repeat(43);
const assignmentId = "00000000-0000-4000-8000-0000000000a1";
const hash = (letter: string) => letter.repeat(64);
const text = (words: string) =>
  JSON.stringify({
    schemaVersion: 1,
    nodes: [
      {
        id: "00000000-0000-4000-8000-000000000000",
        type: "paragraph",
        children: [{ type: "text", text: words, marks: [] }],
      },
    ],
  });

const base = {
  documentKind: "text",
  wordMin: 20,
  wordMax: 40,
  // 23:30 in Zagreb on 20 Dec 2026: the deadline day is the 20th.
  dueAt: new Date("2026-12-20T22:30:00Z"),
  today: "2026-12-11",
  historyFrom: "2026-11-12",
  documentId: "doc-synthetic-1",
  // The one before the window, then the last of two days in it.
  days: ["2026-11-01", "2026-12-09", "2026-12-11"],
  revisions: ["3", "7", "12"],
  hashes: [hash("a"), hash("b"), hash("c")],
};

const bodies: Record<string, string> = {
  [hash("a")]: text("jedna dvije"),
  [hash("b")]: text("jedna dvije tri četiri pet šest"),
  [hash("c")]: text("jedna dvije tri četiri"),
};

function reader(rows: Record<string, unknown>[], kept: Record<string, string> = bodies) {
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    if (sql.includes("read_replay_checkpoints")) {
      const asked = params?.[1] as string[];
      const found = asked.filter((h) => h in kept).map((h) => ({ contentHash: h, body: kept[h] }));
      return { rows: found, rowCount: found.length };
    }
    return { rows, rowCount: rows.length };
  });
  const withActor: WithActor = (provided, run) => {
    expect(provided).toBe(token);
    return run({ query } as never);
  };
  return { read: createWritingPaceReader(withActor), query };
}

it("answers the pace and the words by day of the own work, never its text", async () => {
  const { read, query } = reader([base]);
  const answer = await read(token, assignmentId);
  expect(answer.status).toBe("ok");
  if (answer.status !== "ok") return;
  const { pace } = answer;
  expect(pace.scope).toEqual({ wordMin: 20, wordMax: 40 });
  expect(pace.dueAt).toBe("2026-12-20T22:30:00.000Z");
  expect(pace.deadlineDay).toBe("2026-12-20");
  expect(pace.today).toBe("2026-12-11");
  expect(pace.wordsNow).toBe(4);
  // 16 words missing over 10 days (11th to 20th, both included): 2 a day, rounded up.
  expect(pace.pace).toEqual({
    status: "planned",
    wordsPerDay: 2,
    remainingWords: 16,
    daysLeft: 10,
  });
  expect(pace.history).toHaveLength(30);
  expect(pace.history[0]).toEqual({ day: "2026-11-12", words: 2, change: 0 });
  expect(pace.history.at(-3)).toEqual({ day: "2026-12-09", words: 6, change: 4 });
  expect(pace.history.at(-2)).toEqual({ day: "2026-12-10", words: 6, change: 0 });
  expect(pace.history.at(-1)).toEqual({ day: "2026-12-11", words: 4, change: -2 });
  expect(JSON.stringify(answer)).not.toContain("jedna");
  // The bodies are asked once, by distinct hash, for the work the database named.
  const bodyCall = query.mock.calls.find(([sql]) => sql.includes("read_replay_checkpoints"));
  expect(bodyCall?.[1]).toEqual(["doc-synthetic-1", [hash("a"), hash("b"), hash("c")]]);
  expect(query.mock.calls[0]?.[1]).toEqual([assignmentId]);
});

it("a body it cannot read is no point: the day keeps the day before", async () => {
  const { read } = reader([base], { [hash("a")]: bodies[hash("a")]!, [hash("b")]: "{not json" });
  const answer = await read(token, assignmentId);
  if (answer.status !== "ok") throw new Error(answer.status);
  expect(answer.pace.wordsNow).toBe(2);
  expect(answer.pace.history.every((day) => day.words === 2)).toBe(true);
});

it("no work yet is zero words; no range is no_scope; the scope falls back to wordMax", async () => {
  const empty = { ...base, documentId: null, days: [], revisions: [], hashes: [] };
  const first = await reader([empty]).read(token, assignmentId);
  if (first.status !== "ok") throw new Error(first.status);
  expect(first.pace.wordsNow).toBe(0);
  expect(first.pace.pace).toEqual({
    status: "planned",
    wordsPerDay: 2,
    remainingWords: 20,
    daysLeft: 10,
  });
  expect(first.pace.history.every((day) => day.words === 0 && day.change === 0)).toBe(true);

  const none = await reader([{ ...base, wordMin: null, wordMax: null }]).read(token, assignmentId);
  if (none.status !== "ok") throw new Error(none.status);
  expect(none.pace.pace).toEqual({ status: "no_scope" });

  const max = await reader([{ ...base, wordMin: null, wordMax: 4 }]).read(token, assignmentId);
  if (max.status !== "ok") throw new Error(max.status);
  expect(max.pace.pace).toEqual({ status: "reached" });
});

it("after the deadline day there is no plan, only what is missing", async () => {
  const late = { ...base, dueAt: new Date("2026-12-01T10:00:00Z") };
  const answer = await reader([late]).read(token, assignmentId);
  if (answer.status !== "ok") throw new Error(answer.status);
  expect(answer.pace.pace).toEqual({ status: "deadline_passed", remainingWords: 16 });
});

it("slides and spreadsheets have no word count and read no body", async () => {
  const { read, query } = reader([{ ...base, documentKind: "slides" }]);
  const answer = await read(token, assignmentId);
  if (answer.status !== "ok") throw new Error(answer.status);
  expect(answer.pace.wordsNow).toBeNull();
  expect(answer.pace.pace).toEqual({ status: "unavailable" });
  expect(answer.pace.history).toEqual([]);
  expect(query.mock.calls.some(([sql]) => sql.includes("read_replay_checkpoints"))).toBe(false);
});

it("no row is not_found and a malformed id never reaches the database", async () => {
  const { read, query } = reader([]);
  expect(await read(token, assignmentId)).toEqual({ status: "not_found" });
  expect(await read(token, "not-a-uuid")).toEqual({ status: "not_found" });
  expect(await read(token, assignmentId.toUpperCase())).toEqual({ status: "not_found" });
  expect(query).toHaveBeenCalledTimes(1);
});

it.each([
  ["two rows", [base, base]],
  ["an unknown kind", [{ ...base, documentKind: "video" }]],
  ["a range out of bounds", [{ ...base, wordMin: 0 }]],
  ["arrays of different length", [{ ...base, revisions: ["3"] }]],
  ["a bad hash", [{ ...base, hashes: [hash("a"), "x", hash("c")] }]],
  ["a bad day", [{ ...base, days: ["2026-11-01", "2026-12-9", "2026-12-11"] }]],
  ["a negative revision", [{ ...base, revisions: ["3", "-1", "12"] }]],
  ["points without a work", [{ ...base, documentId: null }]],
  ["a deadline that is no date", [{ ...base, dueAt: "2026-12-20" }]],
  ["a history window that is no window", [{ ...base, historyFrom: "2026-12-12" }]],
])("a row with %s is unavailable, never a partial answer", async (_name, rows) => {
  expect(await reader(rows as Record<string, unknown>[]).read(token, assignmentId)).toEqual({
    status: "unavailable",
  });
});

it("ZD401 is unauthenticated, any other throw unavailable", async () => {
  const thrower =
    (code?: string): WithActor =>
    () =>
      Promise.reject(Object.assign(new Error("x"), code === undefined ? {} : { code }));
  expect(await createWritingPaceReader(thrower("ZD401"))(token, assignmentId)).toEqual({
    status: "unauthenticated",
  });
  expect(await createWritingPaceReader(thrower("ZD404"))(token, assignmentId)).toEqual({
    status: "unavailable",
  });
  expect(await createWritingPaceReader(thrower())(token, assignmentId)).toEqual({
    status: "unavailable",
  });
});

const { vectors } = JSON.parse(
  readFileSync(
    new URL("../../contracts/vectors/student.assignment-writing-pace.get.json", import.meta.url),
    "utf8",
  ),
) as { vectors: { name: string; response: { status: number; body: Record<string, unknown> } }[] };

it("every success vector is the server's own arithmetic, so a client learns the real rule", () => {
  type Body = {
    scope: { wordMin: number | null; wordMax: number | null };
    today: string;
    deadlineDay: string;
    wordsNow: number | null;
    pace: { status: string };
    history: { day: string; words: number; change: number }[];
  };
  const successes = vectors.filter((vector) => vector.response.status === 200);
  expect(successes.length).toBeGreaterThan(0);
  for (const vector of successes) {
    const body = vector.response.body as unknown as Body;
    const target = body.scope.wordMin ?? body.scope.wordMax;
    if (body.wordsNow === null) {
      expect(body.pace, vector.name).toEqual({ status: "unavailable" });
      expect(body.history, vector.name).toEqual([]);
      continue;
    }
    expect(body.pace, vector.name).toEqual(
      target === null
        ? { status: "no_scope" }
        : dailyWordTarget({
            scopeWords: target,
            wordsNow: body.wordsNow,
            today: body.today,
            deadlineDay: body.deadlineDay,
          }),
    );
    // The history is 30 days ending today, and today ends at wordsNow.
    const points = body.history.map((day, revision) => ({
      day: day.day,
      revision,
      words: day.words,
    }));
    expect(wordsHistory(points, body.history[0]!.day, body.today), vector.name).toEqual({
      status: "ok",
      days: body.history,
    });
    expect(body.history).toHaveLength(30);
    expect(body.history.at(-1)?.words, vector.name).toBe(body.wordsNow);
  }
});
