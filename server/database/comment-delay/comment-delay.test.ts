// The port of the delayed comments and the review mark (SRV-1703) over a
// scripted transaction: the SQL and parameters each call sends, the mapping of
// rows, and the closed statuses for database errors and rows of an unexpected
// shape. The database itself is db/main/tests/201-comment-delay-bank.sql.
import { describe, expect, it } from "vitest";

import type { WithActor } from "../index.ts";

import { createCommentDelay } from "./comment-delay.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

const ID = "7b6c5d4e-3f2a-4b1c-8d9e-0a1b2c3d4e01";
const AT = new Date("2026-11-21T09:00:00.000Z");
const ANCHOR = { nodeId: ID, quote: "odlomak", prefix: "", suffix: "", startHint: 0, endHint: 7 };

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
  return { port: createCommentDelay(withRefs(withActor)), calls };
}
/** A transaction that answers each query with the next list of rows. */
function sequenced(...answers: Record<string, unknown>[][]) {
  const calls: { text: string; values: readonly unknown[] }[] = [];
  const withActor = (async (_token, fn) =>
    fn({
      query: async (text: string, values: readonly unknown[] = []) => {
        calls.push({ text, values });
        const rows = answers[calls.length - 1] ?? [];
        return { rows, rowCount: rows.length };
      },
    } as never)) as WithActor;
  return { port: createCommentDelay(withRefs(withActor)), calls };
}
const ASSIGNMENT = "7b6c5d4e-3f2a-4b1c-8d9e-0a1b2c3d4e0a";
const STUDENT = "7b6c5d4e-3f2a-4b1c-8d9e-0a1b2c3d4e0b";
const WORK_ROW = { assignmentId: ASSIGNMENT, studentId: STUDENT };
const dbError = (code: string) => Object.assign(new Error("izmišljena greška"), { code });
const DRAFT = {
  threadId: ID,
  commentId: ID,
  position: 1,
  text: "Izmišljena napomena.",
  anchor: ANCHOR,
  state: "open",
  createdWindow: AT,
  kind: null,
  criterion: null,
};

describe("createCommentDelay", () => {
  it("creates a draft thread with the anchor as JSON", async () => {
    const run = scripted([{ id: ID }]);
    expect(await run.port.createDraft("t", "doc-a", "Tekst.", ANCHOR)).toEqual({
      status: "ok",
      threadId: ID,
    });
    expect(run.calls[0]!.text).toContain("collaboration.create_comment_draft($1, $2, $3::jsonb)");
    expect(run.calls[0]!.values).toEqual(["doc-a", "Tekst.", JSON.stringify(ANCHOR)]);
  });

  it("creates a general draft with a kind: a null anchor is SQL null, the kind is a parameter", async () => {
    const general = scripted([{ id: ID }]);
    expect(await general.port.createDraftWithKind("t", "doc-a", "Tekst.", null, "sugg")).toEqual({
      status: "ok",
      threadId: ID,
    });
    expect(general.calls[0]!.text).toContain("create_comment_draft_v2($1, $2, $3::jsonb, $4)");
    expect(general.calls[0]!.values).toEqual(["doc-a", "Tekst.", null, "sugg"]);
    const anchored = scripted([{ id: ID }]);
    await anchored.port.createDraftWithKind("t", "doc-a", "Tekst.", ANCHOR, null);
    expect(anchored.calls[0]!.values).toEqual(["doc-a", "Tekst.", JSON.stringify(ANCHOR), null]);
    expect(
      await scripted([], dbError("ZD422")).port.createDraftWithKind("t", "d", "x", null, null),
    ).toEqual({
      status: "invalid",
    });
    expect(await scripted([]).port.createDraftWithKind("t", "d", "x", null, null)).toEqual({
      status: "unavailable",
    });
  });

  it("lists the linked criterion of a draft and refuses one of another shape or a missing one (OC-22)", async () => {
    const criterion = {
      rubricVersion: 0,
      criterionId: "sources",
      title: "workingCriteria.sources",
    };
    expect(await scripted([{ ...DRAFT, criterion }]).port.listDrafts("t", "d")).toMatchObject({
      status: "ok",
      drafts: [{ criterion }],
    });
    for (const bad of [
      undefined,
      "sources",
      { ...criterion, rubricVersion: "0" },
      { ...criterion, criterionId: null },
      { ...criterion, title: undefined },
    ]) {
      expect(await scripted([{ ...DRAFT, criterion: bad }]).port.listDrafts("t", "d")).toEqual({
        status: "unavailable",
      });
    }
  });

  it("lists the kind of a draft and refuses one outside the bank's kinds or a missing one", async () => {
    expect(await scripted([{ ...DRAFT, kind: "must" }]).port.listDrafts("t", "d")).toMatchObject({
      status: "ok",
      drafts: [{ kind: "must" }],
    });
    for (const kind of ["other", undefined, 1]) {
      expect(await scripted([{ ...DRAFT, kind }]).port.listDrafts("t", "d")).toEqual({
        status: "unavailable",
      });
    }
  });

  it("drafts a reply, lists drafts, discards one and publishes", async () => {
    expect(await scripted([{ id: ID }]).port.replyDraft("t", "doc-a", ID, "Tekst.")).toEqual({
      status: "ok",
      commentId: ID,
    });
    const listed = await scripted([DRAFT]).port.listDrafts("t", "doc-a");
    expect(listed).toEqual({
      status: "ok",
      drafts: [{ ...DRAFT, createdWindow: "2026-11-21T09:00:00.000Z" }],
    });
    expect(
      await scripted([{ ...DRAFT, anchor: null }]).port.listDrafts("t", "doc-a"),
    ).toMatchObject({
      status: "ok",
      drafts: [{ anchor: null }],
    });
    const discard = scripted([{}]);
    expect(await discard.port.discardDraft("t", ID)).toEqual({ status: "ok" });
    expect(discard.calls[0]!.text).toContain("collaboration.discard_comment_draft($1::uuid)");
    const publish = scripted([{ published: 3 }]);
    expect(await publish.port.publish("t", "doc-a")).toEqual({ status: "ok", published: 3 });
    expect(publish.calls[0]!.values).toEqual(["doc-a"]);
  });

  it("marks the revision the teacher has seen, and calls the old function without one", async () => {
    const seen = scripted([{ reviewedRevision: "3", reviewedAt: AT }]);
    expect(await seen.port.markReviewed("t", "doc-a", 3)).toMatchObject({
      status: "ok",
      reviewedRevision: 3,
    });
    expect(seen.calls[0]!.text).toContain("collaboration.mark_work_reviewed_v2($1, $2::bigint)");
    expect(seen.calls[0]!.values).toEqual(["doc-a", 3]);
    const plain = scripted([{ reviewedRevision: "4", reviewedAt: AT }]);
    await plain.port.markReviewed("t", "doc-a");
    expect(plain.calls[0]!.text).toContain("collaboration.mark_work_reviewed($1)");
    expect(plain.calls[0]!.values).toEqual(["doc-a"]);
  });

  it("marks a work reviewed and reads the review state with bigint columns as text", async () => {
    expect(
      await scripted([{ reviewedRevision: "4", reviewedAt: AT }]).port.markReviewed("t", "doc-a"),
    ).toEqual({ status: "ok", reviewedRevision: 4, reviewedAt: "2026-11-21T09:00:00.000Z" });
    expect(
      await sequenced(
        [{ reviewedRevision: null, reviewedAt: null, currentRevision: "7" }],
        [],
      ).port.reviewState("t", "doc-a"),
    ).toEqual({
      status: "ok",
      reviewedRevision: null,
      reviewedAt: null,
      currentRevision: 7,
      submittedRevisions: [],
    });
  });

  it("reads the submitted revisions after the review state, in one transaction", async () => {
    const run = sequenced(
      [{ reviewedRevision: "2", reviewedAt: AT, currentRevision: "9" }],
      [WORK_ROW],
      [
        { kind: "submission", revision: "5" },
        { kind: "withdrawal", revision: "5" },
        { kind: "submission", revision: "2" },
        { kind: "submission", revision: "7" },
      ],
      [{ reviewedRevision: "2", reviewedAt: AT, currentRevision: "9" }],
    );
    expect(await run.port.reviewState("t", "doc-a")).toEqual({
      status: "ok",
      reviewedRevision: 2,
      reviewedAt: "2026-11-21T09:00:00.000Z",
      currentRevision: 9,
      submittedRevisions: [2, 5, 7],
    });
    expect(run.calls.map((c) => c.text)).toEqual([
      expect.stringContaining("collaboration.get_work_review_v2($1)"),
      expect.stringContaining("app.teacher_work_get($1)"),
      expect.stringContaining("app.teacher_submission_history($1::uuid, $2::uuid)"),
      expect.stringContaining("collaboration.get_work_review_v2($1)"),
    ]);
    expect(run.calls.map((c) => c.values)).toEqual([
      ["doc-a"],
      ["doc-a"],
      [ASSIGNMENT, STUDENT],
      ["doc-a"],
    ]);
  });

  it("takes the state read after the history, so a submission made between the reads is no error", async () => {
    // READ COMMITTED: the first read saw revision 1, the student then wrote and
    // submitted revision 2 before the history was read.
    const run = sequenced(
      [{ reviewedRevision: "1", reviewedAt: AT, currentRevision: "1" }],
      [WORK_ROW],
      [
        { kind: "submission", revision: "1" },
        { kind: "submission", revision: "2" },
      ],
      [{ reviewedRevision: "1", reviewedAt: AT, currentRevision: "2" }],
    );
    expect(await run.port.reviewState("t", "doc-a")).toEqual({
      status: "ok",
      reviewedRevision: 1,
      reviewedAt: "2026-11-21T09:00:00.000Z",
      currentRevision: 2,
      submittedRevisions: [1, 2],
    });
  });

  it("has no submitted revision for a work outside the teacher's list and asks no history", async () => {
    const run = sequenced([{ reviewedRevision: "2", reviewedAt: AT, currentRevision: "4" }], []);
    expect(await run.port.reviewState("t", "doc-a")).toMatchObject({ submittedRevisions: [] });
    expect(run.calls).toHaveLength(2);
  });

  it.each([
    ["two works", [WORK_ROW, WORK_ROW], []],
    ["a work without a student", [{ ...WORK_ROW, studentId: null }], []],
    ["an assignment that is no uuid", [{ ...WORK_ROW, assignmentId: "x" }], []],
    ["an unknown event", [WORK_ROW], [{ kind: "return", revision: "2" }]],
    ["a revision 0", [WORK_ROW], [{ kind: "submission", revision: "0" }]],
    ["a revision above the current", [WORK_ROW], [{ kind: "submission", revision: "5" }]],
    ["a revision that is no number", [WORK_ROW], [{ kind: "submission", revision: "2.5" }]],
  ])("answers unavailable for %s", async (_name, work, history) => {
    expect(
      await sequenced(
        [{ reviewedRevision: "2", reviewedAt: AT, currentRevision: "4" }],
        work as Record<string, unknown>[],
        history as Record<string, unknown>[],
        [{ reviewedRevision: "2", reviewedAt: AT, currentRevision: "4" }],
      ).port.reviewState("t", "doc-a"),
    ).toEqual({ status: "unavailable" });
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "not_found"],
    ["ZD409", "conflict"],
    ["ZD422", "invalid"],
    ["08006", "unavailable"],
  ])("maps %s to %s", async (code, status) => {
    expect(await scripted([], dbError(code)).port.publish("t", "doc-a")).toEqual({ status });
    expect(await scripted([], dbError(code)).port.listDrafts("t", "doc-a")).toEqual({ status });
  });

  it("answers unavailable for a malformed row or a throwing error code", async () => {
    for (const row of [
      { ...DRAFT, state: "published" },
      { ...DRAFT, anchor: 5 },
      { ...DRAFT, createdWindow: "nije datum" },
      { ...DRAFT, position: 1.5 },
    ]) {
      expect(await scripted([row]).port.listDrafts("t", "doc-a")).toEqual({
        status: "unavailable",
      });
    }
    expect(await scripted([{ published: 0 }]).port.publish("t", "doc-a")).toEqual({
      status: "unavailable",
    });
    expect(await scripted([]).port.createDraft("t", "doc-a", "x", ANCHOR)).toEqual({
      status: "unavailable",
    });
    expect(
      await scripted([{ reviewedRevision: "0", reviewedAt: AT }]).port.markReviewed("t", "d"),
    ).toEqual({ status: "unavailable" });
    for (const row of [
      { reviewedRevision: "x", reviewedAt: AT, currentRevision: "1" },
      // SRV-V21-REVIEWEDAT: the revision and its instant come together or not at all.
      { reviewedRevision: "1", reviewedAt: null, currentRevision: "1" },
      { reviewedRevision: null, reviewedAt: AT, currentRevision: "1" },
      { reviewedRevision: "1", reviewedAt: "2026-11-21T09:00:00Z", currentRevision: "1" },
      { reviewedRevision: "1", reviewedAt: new Date(Number.NaN), currentRevision: "1" },
    ]) {
      expect(await scripted([row]).port.reviewState("t", "d")).toEqual({ status: "unavailable" });
    }
    const hostile = {
      get code(): string {
        throw new Error("nema koda");
      },
    };
    expect(await scripted([], hostile).port.publish("t", "doc-a")).toEqual({
      status: "unavailable",
    });
  });

  describe("publishListed", () => {
    const ID2 = "7b6c5d4e-3f2a-4b1c-8d9e-0a1b2c3d4e02";
    /** One answer per query, in order. */
    /** The first query takes the lock of the drafts and answers one row (void). */
    function sequenced(answers: Record<string, unknown>[][]) {
      const calls: string[] = [];
      const values: (readonly unknown[])[] = [];
      const withActor = (async (_token, fn) =>
        fn({
          query: async (text: string, sent: readonly unknown[] = []) => {
            calls.push(text);
            values.push(sent);
            const rows = calls.length === 1 ? [{}] : (answers[calls.length - 2] ?? []);
            return { rows, rowCount: rows.length };
          },
        } as never)) as WithActor;
      return { port: createCommentDelay(withRefs(withActor)), calls, values };
    }
    const drafts = [DRAFT, { ...DRAFT, commentId: ID2, position: 2 }];

    it("publishes when the ids are exactly the caller's drafts, in any case and order", async () => {
      const run = sequenced([drafts, [{ published: 2 }]]);
      expect(await run.port.publishListed("t", "doc-a", [ID2.toUpperCase(), ID])).toEqual({
        status: "ok",
        published: 2,
      });
      expect(run.calls[0]).toContain(
        "pg_advisory_xact_lock(hashtextextended('comment_draft:' || $1::uuid || app.current_user_id(), 0))",
      );
      expect(run.values[0]).toEqual(["doc-a"]);
      expect(run.calls[1]).toContain("collaboration.list_comment_drafts_v2($1)");
      expect(run.calls[2]).toContain("collaboration.publish_comments($1)");
    });

    it.each([
      ["an id that is not a draft", [ID, "7b6c5d4e-3f2a-4b1c-8d9e-0a1b2c3d4e09"]],
      ["a draft the teacher did not see", [ID]],
      ["the same id twice", [ID, ID.toUpperCase()]],
    ])("is a conflict and publishes nothing for %s", async (_, ids) => {
      const run = sequenced([drafts, [{ published: 2 }]]);
      expect(await run.port.publishListed("t", "doc-a", ids)).toEqual({ status: "conflict" });
      expect(run.calls).toHaveLength(2);
    });

    it("is a conflict when no draft is left", async () => {
      const run = sequenced([[], [{ published: 1 }]]);
      expect(await run.port.publishListed("t", "doc-a", [ID])).toEqual({ status: "conflict" });
      expect(run.calls).toHaveLength(2);
    });

    it("is a conflict when the publish counts a draft written after the list", async () => {
      const run = sequenced([drafts, [{ published: 3 }]]);
      expect(await run.port.publishListed("t", "doc-a", [ID, ID2])).toEqual({
        status: "conflict",
      });
    });
  });
});
