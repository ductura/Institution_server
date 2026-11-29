// FUN-ROKOVI-LJUSKA-SRV: the port of institution.upcoming_deadlines over a fake
// withActor: exactly one SQL statement with the limit, whatever the number of
// rows, and every row checked whole (never a partial list). The same read over
// the live database roles is server/http/upcoming-deadlines.pg.integration.test.ts.
// All values are invented.
import { describe, expect, it } from "vitest";

import { createUpcomingDeadlinesReader, UPCOMING_DEADLINES_SQL } from "./upcoming-deadlines.ts";
import type { WithActor } from "./with-actor.ts";

const ROW = {
  kind: "submission",
  assignmentId: "00000000-0000-4000-8000-0000000019a2",
  courseId: "00000000-0000-4000-8000-0000000019c2",
  courseName: "Izmišljeni kolegij B",
  title: "Izmišljeni seminar o rijekama",
  dueAt: new Date("2027-03-12T22:59:00.000Z"),
  extended: false,
  pendingCount: null,
};
const REVIEW = {
  ...ROW,
  kind: "review",
  assignmentId: "00000000-0000-4000-8000-0000000019a1",
  pendingCount: 2,
};

/** A fake withActor that answers rows (or throws) and records every statement. */
function fakeWithActor(rows: () => Record<string, unknown>[]) {
  const statements: { token: unknown; sql: string; args: readonly unknown[] }[] = [];
  const withActor: WithActor = async (token, run) =>
    run({
      async query<Row>(sql: string, args: readonly unknown[] = []) {
        statements.push({ token, sql, args });
        const answer = rows() as Row[];
        return { rows: answer, rowCount: answer.length };
      },
    });
  return { withActor, statements };
}

describe("createUpcomingDeadlinesReader", () => {
  it("makes exactly one SQL statement, with the limit, whatever the number of rows", async () => {
    const { withActor, statements } = fakeWithActor(() => [
      REVIEW,
      ROW,
      { ...ROW, courseId: null, courseName: null },
    ]);
    const read = await createUpcomingDeadlinesReader(withActor)("izmisljeni-token", 3);
    expect(statements).toEqual([
      { token: "izmisljeni-token", sql: UPCOMING_DEADLINES_SQL, args: [3] },
    ]);
    expect(read).toEqual({
      status: "ok",
      items: [
        {
          kind: "review",
          assignmentId: REVIEW.assignmentId,
          courseId: ROW.courseId,
          courseName: ROW.courseName,
          title: ROW.title,
          dueAt: "2027-03-12T22:59:00.000Z",
          pendingCount: 2,
        },
        {
          kind: "submission",
          assignmentId: ROW.assignmentId,
          courseId: ROW.courseId,
          courseName: ROW.courseName,
          title: ROW.title,
          dueAt: "2027-03-12T22:59:00.000Z",
          extended: false,
        },
        expect.objectContaining({ kind: "submission", courseId: null, courseName: null }),
      ],
    });
  });

  it.each([
    ["an unknown kind", { ...ROW, kind: "grade" }],
    ["a malformed assignment id", { ...ROW, assignmentId: "nije-uuid" }],
    ["an empty title", { ...ROW, title: "" }],
    ["a due time that is no date", { ...ROW, dueAt: "2027-03-12" }],
    ["a course id without a name", { ...ROW, courseName: null }],
    ["a submission with a pending count", { ...ROW, pendingCount: 1 }],
    ["a submission without extended", { ...ROW, extended: null }],
    ["a review with no work waiting", { ...REVIEW, pendingCount: 0 }],
    ["a review without a course", { ...REVIEW, courseId: null, courseName: null }],
    ["a review marked extended", { ...REVIEW, extended: true }],
  ])("makes the whole read unavailable for %s, never a partial list", async (_, bad) => {
    const { withActor } = fakeWithActor(() => [ROW, bad]);
    expect(await createUpcomingDeadlinesReader(withActor)("t", 5)).toEqual({
      status: "unavailable",
    });
  });

  it("is unavailable when the database returns more rows than the limit", async () => {
    const { withActor } = fakeWithActor(() => [ROW, ROW]);
    expect(await createUpcomingDeadlinesReader(withActor)("t", 1)).toEqual({
      status: "unavailable",
    });
  });

  it("is unauthenticated on ZD401 and unavailable on any other failure", async () => {
    const zd401 = Object.assign(new Error("not authenticated"), { code: "ZD401" });
    const fail = (thrown: unknown) =>
      createUpcomingDeadlinesReader(
        fakeWithActor(() => {
          throw thrown;
        }).withActor,
      )("t", 3);
    expect(await fail(zd401)).toEqual({ status: "unauthenticated" });
    expect(await fail(Object.assign(new Error("limit"), { code: "22023" }))).toEqual({
      status: "unavailable",
    });
  });
});
