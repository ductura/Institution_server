import { describe, expect, it } from "vitest";

import { readStudentEnrollments } from "./student-enrollments.ts";
import type { WithActor } from "./with-actor.ts";

const TOKEN = "izmisljeni-token";
const COURSE = "0b9f6c1e-1d2a-4c3b-8e4f-5a6b7c8d9e01";
const OTHER_COURSE = "0b9f6c1e-1d2a-4c3b-8e4f-5a6b7c8d9e02";
const GROUP = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a01";
const AT = new Date("2026-10-01T08:00:00.000Z");

const row = (extra: Record<string, unknown> = {}) => ({
  courseId: COURSE,
  courseName: "Izmišljeni kolegij",
  academicYear: "2026/2027",
  groupId: GROUP,
  groupName: "Izmišljena grupa A",
  enrolledAt: AT,
  semester: null,
  ects: null,
  ...extra,
});

const rowsOf =
  (rows: readonly Record<string, unknown>[], seen: unknown[] = []): WithActor =>
  async (token, run) => {
    seen.push(token);
    return run({ query: async () => ({ rows: rows as never[], rowCount: rows.length }) } as never);
  };

const failing =
  (code: string): WithActor =>
  async () => {
    throw Object.assign(new Error("izmišljena greška"), { code });
  };

describe("readStudentEnrollments", () => {
  it("maps the rows in the database's order and reads with the caller's token only", async () => {
    const seen: unknown[] = [];
    const read = await readStudentEnrollments(
      rowsOf(
        [
          row({ semester: "full_year", ects: 16.5 }),
          row({ courseId: OTHER_COURSE, groupId: null, groupName: null }),
        ],
        seen,
      ),
      TOKEN,
    );
    expect(seen).toEqual([TOKEN]);
    expect(read).toEqual({
      kind: "ok",
      enrollments: [
        {
          courseId: COURSE,
          courseName: "Izmišljeni kolegij",
          academicYear: "2026/2027",
          group: { id: GROUP, name: "Izmišljena grupa A" },
          enrolledAt: "2026-10-01T08:00:00.000Z",
          semester: "full_year",
          ects: 16.5,
        },
        {
          courseId: OTHER_COURSE,
          courseName: "Izmišljeni kolegij",
          academicYear: "2026/2027",
          group: null,
          enrolledAt: "2026-10-01T08:00:00.000Z",
          semester: null,
          ects: null,
        },
      ],
    });
  });

  it("no course is an empty list, not an error", async () => {
    expect(await readStudentEnrollments(rowsOf([]), TOKEN)).toEqual({
      kind: "ok",
      enrollments: [],
    });
  });

  it("ZD401 is unauthorized; any other failure is unavailable", async () => {
    expect(await readStudentEnrollments(failing("ZD401"), TOKEN)).toEqual({ kind: "unauthorized" });
    expect(await readStudentEnrollments(failing("ZD403"), TOKEN)).toEqual({ kind: "unavailable" });
    expect(await readStudentEnrollments(failing("57014"), TOKEN)).toEqual({ kind: "unavailable" });
  });

  it.each([
    ["an upper-case course id", { courseId: OTHER_COURSE.toUpperCase() }],
    ["an empty name", { courseName: "" }],
    ["a malformed academic year", { academicYear: "2026-2027" }],
    ["a time as text", { enrolledAt: "2026-10-01T08:00:00.000Z" }],
    ["an invalid time", { enrolledAt: new Date(Number.NaN) }],
    ["a group id without a name", { groupName: null }],
    ["a group name without an id", { groupId: null }],
    ["a malformed group id", { groupId: "grupa" }],
    ["an empty group name", { groupName: "" }],
    // KOL-SRV-UPISI-SEMESTAR: the profile's semester and ECTS, or null; nothing else.
    ["a semester outside winter, summer and full_year", { semester: "spring" }],
    ["a missing semester", { semester: undefined }],
    ["ECTS as text", { ects: "5" }],
    ["ECTS of zero", { ects: 0 }],
    ["negative ECTS", { ects: -1 }],
    ["ECTS above 120", { ects: 120.5 }],
    ["ECTS that is not finite", { ects: Number.POSITIVE_INFINITY }],
    ["a missing ECTS", { ects: undefined }],
  ])("%s makes the whole read unavailable, never a shorter list", async (_, extra) => {
    expect(
      await readStudentEnrollments(
        rowsOf([row(), row({ courseId: OTHER_COURSE, ...extra })]),
        TOKEN,
      ),
    ).toEqual({
      kind: "unavailable",
    });
  });

  it("a valid second course is read, so the cases above fail on the field alone", async () => {
    const read = await readStudentEnrollments(
      rowsOf([row(), row({ courseId: OTHER_COURSE })]),
      TOKEN,
    );
    expect(read.kind).toBe("ok");
  });

  it.each([
    ["winter", 5],
    ["summer", 0.5],
    ["full_year", 120],
  ])("the semester %s with %s ECTS is read as it is", async (semester, ects) => {
    const read = await readStudentEnrollments(rowsOf([row({ semester, ects })]), TOKEN);
    expect(read).toMatchObject({ kind: "ok", enrollments: [{ semester, ects }] });
  });

  it("the same course twice is unavailable", async () => {
    expect(await readStudentEnrollments(rowsOf([row(), row()]), TOKEN)).toEqual({
      kind: "unavailable",
    });
  });
});
