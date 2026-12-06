// KOL-SRV-MODEL on the dev fake server: a student of the course reads its page, no session is 401
// and an unknown, a malformed or another student's course reads 404.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const PAGE = (id: string) => `/api/v1/student/courses/${id}`;

describe("course page", () => {
  it("a student of the course reads the header and own assignments", async () => {
    const state = createState();
    const headers = await signIn(state, "student");
    const answer = await send(state, PAGE(IDS.course), { headers });
    expect(answer.status).toBe(200);
    expect(contractProblems("student.course.get", answer)).toEqual([]);
    const body = answer.json as {
      course: { courseId: string; hours: unknown[]; source: unknown };
      assignments: { courseId: string }[];
      passingRules: unknown;
    };
    expect(body.course.courseId).toBe(IDS.course);
    expect(body.course.hours).toEqual([]);
    expect(body.course.source).toBeNull();
    expect(body.assignments.length).toBeGreaterThan(0);
    expect(body.assignments.every((a) => a.courseId === IDS.course)).toBe(true);
    expect(body.passingRules).toBeNull();
  });

  it("no session is 401", async () => {
    const answer = await send(createState(), PAGE(IDS.course));
    expect(answer.status).toBe(401);
  });

  it("an unknown, a malformed and a foreign course is 404", async () => {
    const state = createState();
    const headers = await signIn(state, "student");
    const unknown = "00000000-0000-4000-8000-00000000ffff";
    expect((await send(state, PAGE(unknown), { headers })).status).toBe(404);
    expect((await send(state, PAGE("nije-uuid"), { headers })).status).toBe(404);
    const other = state.courses.find((c) => !c.studentIds.includes(IDS.student));
    expect(other).toBeDefined();
    expect((await send(state, PAGE(other?.id ?? unknown), { headers })).status).toBe(404);
  });
});
