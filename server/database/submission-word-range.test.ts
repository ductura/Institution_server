import { describe, expect, it, vi } from "vitest";

import { createSubmissionWordRangeReader, RANGE_SQL, SOURCE_SQL } from "./submission-word-range.ts";
import type { WithActor } from "./with-actor.ts";

// The database answers snake_case keys; built from pairs (naming-convention).
const rangeRow = (
  outcome: string,
  min: number | null,
  max: number | null,
): Record<string, unknown> =>
  Object.fromEntries([
    ["outcome", outcome],
    ["word_min", min],
    ["word_max", max],
  ]);

// IDE-F3-SRV-PREDAJA-BLOK: the reads the word range of the third major needs,
// over a fake transaction. Invented data only.

const token = "E".repeat(43);
const assignmentId = "00000000-0000-4000-8000-0000000000b1";
const input = { documentId: "izmisljeni-rad-1", revision: 4 };
const text = (words: string) =>
  JSON.stringify({
    schemaVersion: 3,
    sources: [],
    nodes: [
      {
        id: "00000000-0000-4000-8000-000000000000",
        type: "paragraph",
        children: [
          { type: "text", text: words, marks: [] },
          { type: "footnote", text: "Fusnota od pet riječi ovdje." },
        ],
      },
    ],
  });
const own = { documentKind: "text", assignmentId, body: text("Jedan dva tri četiri") };

function reader(options: {
  own?: Record<string, unknown>[];
  range?: Record<string, unknown>[];
  body?: unknown;
}) {
  const source = options.body === undefined ? own : { ...own, body: options.body };
  const query = vi.fn(async (sql: string, _params?: readonly unknown[]) => {
    const rows =
      sql === SOURCE_SQL
        ? (options.own ?? [source])
        : sql === RANGE_SQL
          ? (options.range ?? [rangeRow("found", 3, 10)])
          : [];
    return { rows, rowCount: rows.length };
  });
  const withActor: WithActor = (provided, run) => {
    expect(provided).toBe(token);
    return run({ query } as never);
  };
  return { read: createSubmissionWordRangeReader(withActor), query };
}

describe("createSubmissionWordRangeReader", () => {
  it("counts the own revision without the footnote and returns the range, never the text", async () => {
    const { read, query } = reader({});
    const answer = await read(token, input);
    expect(answer).toEqual({ status: "count", words: 4, range: { wordMin: 3, wordMax: 10 } });
    expect(JSON.stringify(answer)).not.toContain("Jedan");
    expect(query.mock.calls.map(([sql, params]) => [sql, params])).toEqual([
      [SOURCE_SQL, ["izmisljeni-rad-1", 4]],
      [RANGE_SQL, [assignmentId]],
    ]);
  });

  it("asks the database door that decides who acts for the work, with the document and revision only", () => {
    expect(SOURCE_SQL).toContain("app.read_submission_word_source($1, $2)");
  });

  it("reads nothing more for a document that is not the caller's at that revision", async () => {
    const { read, query } = reader({ own: [] });
    expect(await read(token, input)).toEqual({ status: "none" });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("does not count a work that is not text", async () => {
    const { read, query } = reader({ own: [{ ...own, documentKind: "slides" }] });
    expect(await read(token, input)).toEqual({ status: "none" });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("counts nothing when no bound is set or the range is not the caller's", async () => {
    for (const range of [[rangeRow("found", null, null)], [rangeRow("not_found", null, null)]]) {
      const { read, query } = reader({ range, body: "{not json" });
      expect(await read(token, input)).toEqual({ status: "none" });
      expect(query).toHaveBeenCalledTimes(2);
    }
  });

  it("keeps a null bound as no bound", async () => {
    const { read } = reader({ range: [rangeRow("found", null, 2)] });
    expect(await read(token, input)).toEqual({
      status: "count",
      words: 4,
      range: { wordMin: null, wordMax: 2 },
    });
  });

  it("is unreadable, never a pass, when the body is missing or not a document", async () => {
    for (const body of [null, "{not json", JSON.stringify({ schemaVersion: 99 })]) {
      const { read } = reader({ body });
      expect(await read(token, input)).toEqual({ status: "unreadable" });
    }
  });

  it("throws on a row it cannot vouch for", async () => {
    for (const options of [
      { own: [{ ...own, body: 7 }] },
      { own: [{ ...own, documentKind: "pdf" }] },
      { own: [{ ...own, assignmentId: "nije-uuid" }] },
      { own: [own, own] },
      { range: [] },
      { range: [rangeRow("found", 0, null)] },
      { range: [rangeRow("found", 11, 10)] },
      { range: [rangeRow("maybe", null, null)] },
    ]) {
      await expect(reader(options).read(token, input)).rejects.toThrow(
        "Invalid submission word range response",
      );
    }
  });
});
