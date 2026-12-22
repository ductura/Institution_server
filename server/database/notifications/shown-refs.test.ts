// ARH-S8c-3f: the lists of a teacher name a work and a student only as the caller may be shown
// them. A fake transaction; every value is invented.
import { describe, expect, it } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { WithActor } from "../index.ts";

import { createNotifications } from "./index.ts";

const N1 = "00000000-0000-4000-8000-000000002401";
const N2 = "00000000-0000-4000-8000-000000002402";
const TARGET = "00000000-0000-4000-8000-000000002403";
const STUDENT = "00000000-0000-4000-8000-000000002404";
const LABEL = "00000000-0000-4000-8000-000000002405";
const WORK = "izmisljeni-rad";
const AT = new Date("2026-12-03T08:00:00.000Z");
const TIMES = { createdAt: AT, readAt: null };

/** The list query answers `rows`; the read of the states answers none. */
function listOf(rows: readonly object[], withheld: boolean) {
  const inner: WithActor = (_token, run) =>
    run({
      query: ((sql: string) =>
        Promise.resolve(
          sql.includes("notification_states")
            ? { rows: [], rowCount: 0 }
            : { rows, rowCount: rows.length },
        )) as never,
    });
  return createNotifications(withRefs(inner, withheld ? { [LABEL]: WORK } : {}, withheld));
}

describe("the work of a notification", () => {
  const message = { id: N1, kind: "message_posted", targetId: TARGET, documentId: WORK };
  const objection = { id: N2, kind: "assessment_objection", objectionId: TARGET, documentId: WORK };

  it("is the label while the names are withheld, and the work itself otherwise", async () => {
    for (const [withheld, documentId] of [
      [true, LABEL],
      [false, WORK],
    ] as const) {
      const messages = listOf([{ ...message, ...TIMES }], withheld);
      expect(await messages.listMessagesAndSlots("t", null)).toMatchObject([
        { id: N1, documentId },
      ]);
      const objections = listOf([{ ...objection, ...TIMES }], withheld);
      expect(await objections.listAssessmentObjections("t", null)).toMatchObject([
        { id: N2, documentId },
      ]);
    }
  });
});

describe("the student of a work event", () => {
  const rows = [
    { id: N1, kind: "submission_received", targetId: TARGET, studentId: STUDENT, ...TIMES },
    { id: N2, kind: "mentorship_requested", targetId: TARGET, studentId: STUDENT, ...TIMES },
  ];

  it("is neither the student nor the label while the names are withheld", async () => {
    expect(await listOf(rows, true).listWorkEvents("t", null)).toMatchObject([
      { id: N1, studentId: N1 },
      { id: N2, studentId: STUDENT },
    ]);
  });

  it("is the student otherwise", async () => {
    expect(await listOf(rows, false).listWorkEvents("t", null)).toMatchObject([
      { id: N1, studentId: STUDENT },
      { id: N2, studentId: STUDENT },
    ]);
  });
});
