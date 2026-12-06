// KOL-SRV-UPISI-SEMESTAR on the dev fake server: student.enrollments.get answers the semester and
// ECTS of each course from its profile, null without one, and lists no course the caller is not a
// student of.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const LIST = "/api/v1/student/enrollments";
type Row = { courseId: string; semester: unknown; ects: unknown };

describe("student enrollments with semester and ECTS", () => {
  it("is null for a course without a profile and the profile's values with one", async () => {
    const state = createState();
    const headers = await signIn(state, "student");
    const before = await send(state, LIST, { headers });
    expect(before.status).toBe(200);
    expect(contractProblems("student.enrollments.get", before)).toEqual([]);
    const rows = (before.json as { enrollments: Row[] }).enrollments;
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect([row.semester, row.ects]).toEqual([null, null]);

    const course = state.courses.find((c) => c.id === IDS.course)!;
    course.profile = { semester: "full_year", ects: 16.5 };
    const after = await send(state, LIST, { headers });
    expect(contractProblems("student.enrollments.get", after)).toEqual([]);
    const own = (after.json as { enrollments: Row[] }).enrollments.find(
      (row) => row.courseId === IDS.course,
    );
    expect(own).toMatchObject({ semester: "full_year", ects: 16.5 });
  });

  it("a profile of a course the caller is no student of does not add it", async () => {
    const state = createState();
    const headers = await signIn(state, "student");
    const other = state.courses.find((c) => !c.studentIds.includes(IDS.student));
    expect(other).toBeDefined();
    other!.profile = { semester: "winter", ects: 5 };
    const answer = await send(state, LIST, { headers });
    const ids = (answer.json as { enrollments: Row[] }).enrollments.map((row) => row.courseId);
    expect(ids).not.toContain(other!.id);
  });
});
