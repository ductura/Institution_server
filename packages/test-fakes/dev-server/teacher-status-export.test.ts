import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

describe("dev fake server: status export of submissions", () => {
  it("serves the CSV and the XLSX of an assignment and of the course to the teacher", async () => {
    const state = createState();
    const headers = await signIn(state, "nastavnik");
    const base = `/api/v1/teacher/assignments/${IDS.assignment}/status-export`;
    const csv = await send(state, `${base}?format=csv`, { headers });
    expect(csv.status).toBe(200);
    expect(contractProblems("teacher.assignment-status-export.get", csv)).toEqual([]);
    expect(csv.headers["content-disposition"]).toBe('attachment; filename="stanje-predaja.csv"');
    expect(csv.headers["cache-control"]).toBe("private, no-store");
    const course = await send(
      state,
      `/api/v1/teacher/courses/${IDS.course}/status-export?format=xlsx`,
      { headers },
    );
    expect(course.status).toBe(200);
    expect(contractProblems("teacher.course-status-export.get", course)).toEqual([]);
    expect(course.headers["content-disposition"]).toBe(
      'attachment; filename="stanje-predaja-kolegij.xlsx"',
    );
  });

  it("refuses a student with 403, an unknown format with 422 and a practice assignment with 404", async () => {
    const state = createState();
    const student = await signIn(state, "student");
    const base = `/api/v1/teacher/assignments/${IDS.assignment}/status-export`;
    expect((await send(state, `${base}?format=csv`, { headers: student })).status).toBe(403);
    expect((await send(state, `${base}?format=csv`)).status).toBe(401);
    const headers = await signIn(state, "nastavnik");
    expect((await send(state, `${base}?format=pdf`, { headers })).status).toBe(422);
    state.assignments.find((a) => a.id === IDS.assignment)!.content.isPractice = true;
    expect((await send(state, `${base}?format=csv`, { headers })).status).toBe(404);
  });
});
