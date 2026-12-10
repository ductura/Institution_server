// NF-N-KAL-SRV: the port of the teacher's deadline calendar over a fake
// withActor: one SQL statement with the two days, a range the contract refuses
// never reaches the database, every row checked whole (never a partial list),
// and the statement itself leaves out reasons and persons. The same read over
// the live roles is server/http/teacher-deadline-calendar.pg.integration.test.ts.
// All values are invented.
import { describe, expect, it } from "vitest";

import {
  createDeadlineCalendarReader,
  DEADLINE_CALENDAR_MAX_ITEMS,
  DEADLINE_CALENDAR_SQL,
  deadlineCalendarItemOf,
  isDeadlineCalendarRange,
} from "./teacher-deadline-calendar.ts";
import type { WithActor } from "./with-actor.ts";

const A = "00000000-0000-4000-8000-0000000019a1";
const K = "00000000-0000-4000-8000-0000000019c1";
const M = "00000000-0000-4000-8000-0000000019d1";
const COURSE_ROW = {
  kind: "assignment_due",
  at: new Date("2027-03-10T22:59:00.000Z"),
  day: "2027-03-10",
  title: "Izmišljeni esej",
  label: null,
  state: null,
  assignmentId: A,
  courseId: K,
  courseName: "Izmišljeni kolegij",
  mentorshipId: null,
};
const MENTOR_ROW = {
  ...COURSE_ROW,
  kind: "consultation",
  state: "confirmed",
  courseId: null,
  courseName: null,
  mentorshipId: M,
};
const RANGE = { from: "2027-03-01", to: "2027-03-31" };

function fakeWithActor(rows: () => Record<string, unknown>[]) {
  const statements: { sql: string; args: readonly unknown[] }[] = [];
  const withActor: WithActor = async (_token, run) =>
    run({
      async query<Row>(sql: string, args: readonly unknown[] = []) {
        statements.push({ sql, args });
        const answer = rows() as Row[];
        return { rows: answer, rowCount: answer.length };
      },
    });
  return { withActor, statements };
}

describe("isDeadlineCalendarRange", () => {
  it("takes two real days, from not after to, at most 92 days both included", () => {
    expect(isDeadlineCalendarRange("2027-03-01", "2027-03-01")).toBe(true);
    expect(isDeadlineCalendarRange("2027-01-01", "2027-04-02")).toBe(true); // 92 days
    expect(isDeadlineCalendarRange("2027-01-01", "2027-04-03")).toBe(false); // 93 days
    expect(isDeadlineCalendarRange("2027-03-02", "2027-03-01")).toBe(false);
    expect(isDeadlineCalendarRange("2027-02-30", "2027-03-01")).toBe(false);
    expect(isDeadlineCalendarRange("2027-3-1", "2027-03-02")).toBe(false);
    expect(isDeadlineCalendarRange("", "")).toBe(false);
  });
});

describe("the statement", () => {
  it("never names a reason, a student or a creator, and is bound to Europe/Zagreb", () => {
    expect(DEADLINE_CALENDAR_SQL).not.toMatch(/reason|student_id\s+AS|created_by|\bcount\(/iu);
    expect(DEADLINE_CALENDAR_SQL).toContain("Europe/Zagreb");
  });
});

describe("createDeadlineCalendarReader", () => {
  it("reads in one statement with the two days and returns every row checked", async () => {
    const { withActor, statements } = fakeWithActor(() => [COURSE_ROW, MENTOR_ROW]);
    const answer = await createDeadlineCalendarReader(withActor)("t".repeat(43), RANGE);
    expect(statements).toHaveLength(1);
    expect(statements[0]).toEqual({
      sql: DEADLINE_CALENDAR_SQL,
      args: ["2027-03-01", "2027-03-31"],
    });
    expect(answer).toMatchObject({
      status: "ok",
      items: [
        { kind: "assignment_due", at: "2027-03-10T22:59:00.000Z", courseId: K },
        { kind: "consultation", state: "confirmed", courseId: null, mentorshipId: M },
      ],
    });
  });

  it("does not run a range the contract refuses", async () => {
    const { withActor, statements } = fakeWithActor(() => []);
    const read = createDeadlineCalendarReader(withActor);
    expect(await read("t".repeat(43), { from: "2027-04-01", to: "2027-03-01" })).toEqual({
      status: "unavailable",
    });
    expect(statements).toHaveLength(0);
  });

  it("makes the whole read unavailable for one bad row or too many rows", async () => {
    const bad = fakeWithActor(() => [COURSE_ROW, { ...COURSE_ROW, title: "" }]);
    expect(await createDeadlineCalendarReader(bad.withActor)("t", RANGE)).toEqual({
      status: "unavailable",
    });
    const many = fakeWithActor(() =>
      Array.from({ length: DEADLINE_CALENDAR_MAX_ITEMS + 1 }, () => COURSE_ROW),
    );
    expect(await createDeadlineCalendarReader(many.withActor)("t", RANGE)).toEqual({
      status: "unavailable",
    });
  });

  it("maps the database errors: ZD401 unauthenticated, ZD403 forbidden, any other unavailable", async () => {
    const failing =
      (code: unknown): WithActor =>
      async () => {
        throw Object.assign(new Error("x"), { code });
      };
    const outcome = (code: unknown) => createDeadlineCalendarReader(failing(code))("t", RANGE);
    expect(await outcome("ZD401")).toEqual({ status: "unauthenticated" });
    expect(await outcome("ZD403")).toEqual({ status: "forbidden" });
    expect(await outcome("XX000")).toEqual({ status: "unavailable" });
    expect(await outcome(undefined)).toEqual({ status: "unavailable" });
  });
});

describe("deadlineCalendarItemOf", () => {
  it("accepts the two shapes and refuses a row that is neither", () => {
    expect(deadlineCalendarItemOf(COURSE_ROW)).not.toBeNull();
    expect(deadlineCalendarItemOf(MENTOR_ROW)).not.toBeNull();
    // An extension and a late exception may belong to a course or to a mentored work.
    for (const kind of ["extension", "late_exception"]) {
      expect(deadlineCalendarItemOf({ ...COURSE_ROW, kind })).not.toBeNull();
      expect(
        deadlineCalendarItemOf({ ...MENTOR_ROW, kind, state: null, mentorshipId: M }),
      ).toMatchObject({ kind, courseId: null, mentorshipId: M });
    }
    const refused: Record<string, unknown>[] = [
      { ...COURSE_ROW, kind: "other" },
      { ...COURSE_ROW, at: "2027-03-10" },
      { ...COURSE_ROW, day: "2027-02-30" },
      { ...COURSE_ROW, label: "x" }, // a label only for a milestone
      { ...COURSE_ROW, kind: "milestone_due" }, // a milestone needs its label
      { ...COURSE_ROW, state: "confirmed" }, // a state only for a consultation
      { ...MENTOR_ROW, state: null },
      { ...MENTOR_ROW, state: "declined" },
      { ...MENTOR_ROW, courseId: K, courseName: "Izmišljeni kolegij" },
      { ...COURSE_ROW, courseId: null, courseName: null },
      { ...COURSE_ROW, mentorshipId: M }, // a course deadline has no mentorship
      { ...COURSE_ROW, kind: "extension", mentorshipId: M }, // and an item of a mentorship no course
      { ...COURSE_ROW, assignmentId: "not-a-uuid" },
    ];
    for (const row of refused) expect(deadlineCalendarItemOf(row)).toBeNull();
  });
});
