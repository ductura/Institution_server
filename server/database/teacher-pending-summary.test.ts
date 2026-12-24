// NTE-PLO-1-SRV: the port over a fake withActor: a row or a total it cannot
// vouch for makes the whole read unavailable, a half name is refused, and the
// database codes become the answers of the route. All values are invented.
import { describe, expect, it } from "vitest";

import {
  createPendingSummaryReader,
  PENDING_SUMMARY_MAX_ITEMS,
  PENDING_SUMMARY_SQL,
} from "./teacher-pending-summary.ts";
import type { WithActor } from "./with-actor.ts";

const at = new Date("2027-03-01T10:00:00.000Z");
const ID = "00000000-0000-4000-8000-0000000028a1";
const work = {
  assignmentId: ID,
  title: "Esej",
  courseName: null,
  documentId: "doc-1",
  givenName: null,
  familyName: null,
  submittedAt: at,
  afterDeadline: true,
  gradeDraft: false,
  total: 60,
  late: 7,
  withheld: false,
  anyWithheld: false,
};
const LABEL = "00000000-0000-4000-8000-0000000028b1";
const withheldWork = {
  ...work,
  documentId: LABEL,
  submittedAt: null,
  afterDeadline: null,
  withheld: true,
  anyWithheld: true,
};
const withheldQuestion = {
  assignmentId: ID,
  title: "Esej",
  courseName: null,
  documentId: LABEL,
  givenName: null,
  familyName: null,
  waitingSince: null,
  total: 1,
  withheld: true,
  anyWithheld: true,
};

const reader = (
  works: Record<string, unknown>[],
  thrown?: unknown,
  questions: Record<string, unknown>[] = [],
) => {
  const withActor: WithActor = async (_token, run) => {
    if (thrown) throw thrown;
    return run({
      async query<Row>(sql: string) {
        const rows =
          sql === PENDING_SUMMARY_SQL.works
            ? works
            : sql === PENDING_SUMMARY_SQL.questions
              ? questions
              : [];
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  return createPendingSummaryReader(withActor)("t");
};

describe("the port of what waits for a teacher", () => {
  it("keeps the totals of a list longer than what it returns", async () => {
    const answer = await reader([work]);
    expect(answer).toMatchObject({
      status: "ok",
      withheld: false,
      summary: { works: { total: 60, late: 7, items: [{ student: null }] } },
    });
    for (const sql of Object.values(PENDING_SUMMARY_SQL)) {
      expect(sql).toContain(`LIMIT ${PENDING_SUMMARY_MAX_ITEMS}`);
      expect(sql).toContain("count(*) OVER ()");
    }
  });

  it.each([
    ["a half name", { givenName: "Ana" }],
    ["a total below the rows", { total: 0 }],
    ["more late works than works", { late: 61 }],
    ["a text time", { submittedAt: "2027-03-01" }],
    ["no document", { documentId: null }],
    ["no time", { submittedAt: null }],
    ["no word on the lateness", { afterDeadline: null }],
    ["no word on the name", { withheld: undefined }],
    ["no word on the names of all", { anyWithheld: undefined }],
  ])("is unavailable for %s, never a part", async (_name, broken) => {
    expect(await reader([{ ...work, ...broken }])).toEqual({ status: "unavailable" });
  });

  it("gives a withheld work and question their label, without a name or a time", async () => {
    expect(await reader([withheldWork], undefined, [withheldQuestion])).toMatchObject({
      status: "ok",
      withheld: true,
      summary: {
        works: {
          items: [{ documentId: LABEL, student: null, submittedAt: null, afterDeadline: null }],
        },
        questions: { items: [{ documentId: LABEL, student: null, waitingSince: null }] },
      },
    });
  });

  it("says that a name is withheld also when that work is beyond the items", async () => {
    expect(await reader([{ ...work, anyWithheld: true }])).toMatchObject({ withheld: true });
    expect(await reader([], undefined, [withheldQuestion])).toMatchObject({ withheld: true });
  });

  it.each([
    ["a time", { submittedAt: at }],
    ["a lateness", { afterDeadline: false }],
    ["a name", { givenName: "Ana", familyName: "Anić" }],
    ["no label", { documentId: null }],
    ["an id that is not a label", { documentId: "doc-1" }],
  ])("is unavailable for a withheld work with %s", async (_name, broken) => {
    expect(await reader([{ ...withheldWork, ...broken }])).toEqual({ status: "unavailable" });
  });

  it.each([
    ["a time", { waitingSince: at }],
    ["a name", { givenName: "Ana", familyName: "Anić" }],
    ["no label", { documentId: null }],
    ["an id that is not a label", { documentId: "doc-1" }],
  ])("is unavailable for a withheld question with %s", async (_name, broken) => {
    const answer = await reader([], undefined, [{ ...withheldQuestion, ...broken }]);
    expect(answer).toEqual({ status: "unavailable" });
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "forbidden"],
    ["57014", "unavailable"],
  ])("answers %s as %s", async (code, status) => {
    expect(await reader([], { code })).toEqual({ status });
  });
});
