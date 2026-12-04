import { expect, it, vi } from "vitest";

import { REVISION_ZERO_V3_JCS } from "../domain/index.ts";

import { createStudentAssignmentsProgressReader } from "./student-assignments-progress.ts";
import type { WithActor } from "./with-actor.ts";

const token = "D".repeat(43);
const hash = "a".repeat(64);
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
const work = {
  assignmentId: "00000000-0000-4000-8000-0000000000a1",
  documentKind: "text",
  documentId: "doc-synthetic-1",
  currentRevision: "4",
  contentHash: hash,
  lastEditedAt: new Date("2026-10-20T18:42:00Z"),
  hasFeedback: true,
  feedbackUnread: true,
};
const none = {
  assignmentId: "00000000-0000-4000-8000-0000000000a2",
  documentKind: "text",
  documentId: null,
  currentRevision: null,
  contentHash: null,
  lastEditedAt: null,
  hasFeedback: false,
  feedbackUnread: false,
};

function reader(
  rows: Record<string, unknown>[],
  body: unknown = text("Izmišljena rečenica od pet"),
) {
  const query = vi.fn(async (sql: string, _params?: unknown[]) =>
    sql.includes("read_replay_checkpoints")
      ? { rows: body === null ? [] : [{ body }], rowCount: 1 }
      : { rows, rowCount: rows.length },
  );
  const withActor: WithActor = (provided, run) => {
    expect(provided).toBe(token);
    return run({ query } as never);
  };
  return { read: createStudentAssignmentsProgressReader(withActor), query };
}

it("answers the word count of the own text work and never its text", async () => {
  const { read, query } = reader([work, none]);
  const answer = await read(token);
  expect(answer).toEqual({
    status: "ok",
    assignments: [
      {
        assignmentId: work.assignmentId,
        wordCount: 4,
        lastEditedAt: "2026-10-20T18:42:00.000Z",
        hasFeedback: true,
        feedbackUnread: true,
      },
      {
        assignmentId: none.assignmentId,
        wordCount: null,
        lastEditedAt: null,
        hasFeedback: false,
        feedbackUnread: false,
      },
    ],
  });
  expect(JSON.stringify(answer)).not.toContain("Izmišljena");
  expect(JSON.stringify(answer)).not.toContain("doc-synthetic-1");
  // One progress read, then one body read for the one work, by its own hash.
  expect(query).toHaveBeenCalledTimes(2);
  expect(query.mock.calls[1]?.[1]).toEqual(["doc-synthetic-1", hash]);
});

it("counts an empty revision 0 as zero words", async () => {
  expect(await reader([work], REVISION_ZERO_V3_JCS).read(token)).toMatchObject({
    status: "ok",
    assignments: [{ wordCount: 0 }],
  });
});

it.each([
  { name: "no body kept", body: null },
  { name: "not JSON", body: "{" },
  { name: "not a document", body: JSON.stringify({ schemaVersion: 1, nodes: "x" }) },
])("gives no word count when the body cannot be read ($name)", async ({ body }) => {
  expect(await reader([work], body).read(token)).toMatchObject({
    status: "ok",
    assignments: [{ wordCount: null, lastEditedAt: "2026-10-20T18:42:00.000Z" }],
  });
});

it("reads no body of slides or a spreadsheet", async () => {
  const { read, query } = reader([{ ...work, documentKind: "slides" }]);
  expect(await read(token)).toMatchObject({ status: "ok", assignments: [{ wordCount: null }] });
  expect(query).toHaveBeenCalledOnce();
});

it.each([
  { rows: [{ ...work, assignmentId: "not-a-uuid" }] },
  { rows: [{ ...work, documentKind: "video" }] },
  { rows: [{ ...work, contentHash: "short" }] },
  { rows: [{ ...work, currentRevision: "-1" }] },
  { rows: [{ ...work, lastEditedAt: null }] },
  { rows: [{ ...work, hasFeedback: false, feedbackUnread: true }] },
  { rows: [{ ...none, hasFeedback: true }] },
  { rows: [{ ...none, lastEditedAt: new Date() }] },
  { rows: [work, work] },
])("rejects a malformed or duplicate row as a whole", async ({ rows }) => {
  expect(await reader(rows).read(token)).toEqual({ status: "unavailable" });
});

it("separates authentication failure from an unavailable query", async () => {
  const withError = (code: string) =>
    createStudentAssignmentsProgressReader(async () => {
      throw Object.assign(new Error("synthetic"), { code });
    });
  expect(await withError("ZD401")(token)).toEqual({ status: "unauthenticated" });
  expect(await withError("42501")(token)).toEqual({ status: "unavailable" });
});
