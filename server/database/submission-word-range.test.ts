import { describe, expect, it, vi } from "vitest";

import {
  BODY_SQL,
  createSubmissionWordRangeReader,
  OWN_DOCUMENT_AT_REVISION_SQL,
  RANGE_SQL,
} from "./submission-word-range.ts";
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
const hash = "b".repeat(64);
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
const own = { documentKind: "text", contentHash: hash, assignmentId };

function reader(options: {
  own?: Record<string, unknown>[];
  range?: Record<string, unknown>[];
  body?: unknown;
}) {
  const query = vi.fn(async (sql: string, _params?: readonly unknown[]) => {
    const rows =
      sql === OWN_DOCUMENT_AT_REVISION_SQL
        ? (options.own ?? [own])
        : sql === RANGE_SQL
          ? (options.range ?? [rangeRow("found", 3, 10)])
          : sql === BODY_SQL
            ? options.body === null
              ? []
              : [{ body: options.body ?? text("Jedan dva tri četiri") }]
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
      [OWN_DOCUMENT_AT_REVISION_SQL, ["izmisljeni-rad-1", 4]],
      [RANGE_SQL, [assignmentId]],
      [BODY_SQL, ["izmisljeni-rad-1", hash]],
    ]);
  });

  it("filters the document to the caller and the submitted revision in the statement", () => {
    expect(OWN_DOCUMENT_AT_REVISION_SQL).toContain("d.principal_id = app.current_user_id()");
    expect(OWN_DOCUMENT_AT_REVISION_SQL).toContain("d.current_revision = $2");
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

  it("reads no body when no bound is set or the range is not the caller's", async () => {
    for (const range of [[rangeRow("found", null, null)], [rangeRow("not_found", null, null)]]) {
      const { read, query } = reader({ range });
      expect(await read(token, input)).toEqual({ status: "none" });
      expect(query.mock.calls.some(([sql]) => sql === BODY_SQL)).toBe(false);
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
      { own: [{ ...own, contentHash: "x" }] },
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
