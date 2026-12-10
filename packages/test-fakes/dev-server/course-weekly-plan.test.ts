// KOL-TJEDNI-SRV on the dev fake server: the course teacher writes a week and uploads a pdf, a
// student of the course reads the plan and downloads the file, strangers are refused, bad files 422.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const PLAN = `/api/v1/teacher/courses/${IDS.course}/weekly-plan`;
const STUDENT_PLAN = `/api/v1/student/courses/${IDS.course}/weekly-plan`;
const b64 = (text: string) => Buffer.from(text, "latin1").toString("base64");
const PDF = {
  kind: "presentation",
  title: "Izmišljena predavanja",
  fileName: "uvod.pdf",
  fileBase64: b64("%PDF-1.4\nizmisljeno"),
  url: null,
};

type Plan = {
  courseId: string;
  weeks: { weekNumber: number; materials: { materialId: string }[]; assignments: unknown[] }[];
};

async function setUp() {
  const state = createState();
  const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  return { state, teacher };
}

describe("weekly plan of a course", () => {
  it("teacher writes a week and uploads a pdf; the student reads and downloads it", async () => {
    const { state, teacher } = await setUp();
    const empty = await send(state, PLAN, { headers: teacher });
    expect(contractProblems("teacher.course-weekly-plan.get", empty)).toEqual([]);
    expect(empty.json).toEqual({ courseId: IDS.course, weeks: [] });

    const put = await send(state, `${PLAN}/weeks/3`, {
      method: "PUT",
      headers: teacher,
      body: {
        title: "Izmišljeni tjedan",
        startsOn: "2026-10-26",
        note: null,
        assignmentIds: [IDS.assignment],
      },
    });
    expect(put.status).toBe(200);
    expect(contractProblems("teacher.course-week.put", put)).toEqual([]);

    const post = await send(state, `${PLAN}/weeks/3/materials`, {
      method: "POST",
      headers: teacher,
      body: PDF,
    });
    expect(post.status).toBe(200);
    expect(contractProblems("teacher.course-week-materials.post", post)).toEqual([]);
    const plan = post.json as Plan;
    const week = plan.weeks[0];
    expect(week?.weekNumber).toBe(3);
    expect(week?.assignments).toHaveLength(1);
    const materialId = week?.materials[0]?.materialId ?? "";

    const student = await signIn(state, "student");
    const read = await send(state, STUDENT_PLAN, { headers: student });
    expect(read.status).toBe(200);
    expect(contractProblems("student.course-weekly-plan.get", read)).toEqual([]);
    expect(read.json).toEqual(post.json);

    const file = await send(
      state,
      `/api/v1/courses/${IDS.course}/weekly-plan/materials/${materialId}`,
      { headers: student },
    );
    expect(file.status).toBe(200);
    expect(contractProblems("course.weekly-plan-material.get", file)).toEqual([]);
    expect(file.headers["content-disposition"]).toBe('attachment; filename="uvod.pdf"');
    expect(file.headers["cache-control"]).toBe("private, no-store");

    const del = await send(state, `${PLAN}/materials/${materialId}`, {
      method: "DELETE",
      headers: teacher,
    });
    expect(del.status).toBe(200);
    expect(contractProblems("teacher.course-week-materials.delete", del)).toEqual([]);
    expect((del.json as Plan).weeks[0]?.materials).toEqual([]);
    const gone = await send(
      state,
      `/api/v1/courses/${IDS.course}/weekly-plan/materials/${materialId}`,
      { headers: student },
    );
    expect(gone.status).toBe(404);
    expect(
      (await send(state, `${PLAN}/materials/${materialId}`, { method: "DELETE", headers: teacher }))
        .status,
    ).toBe(404);
  });

  it("strangers are refused", async () => {
    const { state, teacher } = await setUp();
    expect((await send(state, PLAN)).status).toBe(401);
    const student = { ...(await signIn(state, "student")), ...ORIGIN };
    // Reading is one rule with the files: a student of the course is 404 on the teacher side, a
    // teacher of only a seminar group is in the team and reads the plan.
    expect((await send(state, PLAN, { headers: student })).status).toBe(404);
    const groupOnly = { ...(await signIn(state, "nastavnik-2")), ...ORIGIN };
    expect((await send(state, PLAN, { headers: groupOnly })).status).toBe(200);
    expect(
      (
        await send(state, `${PLAN}/weeks/1`, {
          method: "PUT",
          headers: groupOnly,
          body: { title: null, startsOn: null, note: null, assignmentIds: [] },
        })
      ).status,
    ).toBe(403);
    expect((await send(state, STUDENT_PLAN, { headers: teacher })).status).toBe(404);
    const other = await signIn(state, "student-2");
    expect((await send(state, STUDENT_PLAN, { headers: other })).status).toBe(404);
    const unknown = "00000000-0000-4000-8000-00000000ffff";
    expect(
      (await send(state, `/api/v1/teacher/courses/${unknown}/weekly-plan`, { headers: teacher }))
        .status,
    ).toBe(404);
    expect(
      (
        await send(state, `${PLAN}/weeks/61`, {
          method: "PUT",
          headers: teacher,
          body: { title: null, startsOn: null, note: null, assignmentIds: [] },
        })
      ).status,
    ).toBe(404);
  });

  it("a bad file or a foreign assignment is 422", async () => {
    const { state, teacher } = await setUp();
    const bad = await send(state, `${PLAN}/weeks/1/materials`, {
      method: "POST",
      headers: teacher,
      body: { ...PDF, fileBase64: b64("nije pdf") },
    });
    expect(bad.status).toBe(422);
    const exe = await send(state, `${PLAN}/weeks/1/materials`, {
      method: "POST",
      headers: teacher,
      body: { ...PDF, fileName: "x.exe" },
    });
    expect(exe.status).toBe(422);
    const foreign = await send(state, `${PLAN}/weeks/1`, {
      method: "PUT",
      headers: teacher,
      body: {
        title: null,
        startsOn: null,
        note: null,
        assignmentIds: ["a5000000-0000-4000-8000-0000000000ff"],
      },
    });
    expect(foreign.status).toBe(422);
  });
});
