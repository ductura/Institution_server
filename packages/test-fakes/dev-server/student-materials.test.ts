// SRV-STU-GRADIVO-SVE on the dev fake server: the student lists the materials of all their courses;
// a file's url downloads it, a link keeps the teacher's address; a teacher and another student do
// not get the course; no session is 401. All values are invented.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const PLAN = `/api/v1/teacher/courses/${IDS.course}/weekly-plan`;
const LIST = "/api/v1/student/materials";
const LINK = "https://izvori.example.invalid/izmisljeni-clanak";

type List = {
  courses: { courseId: string; materials: { materialId: string; url: string }[] }[];
};

describe("student.materials.list.get on the fake", () => {
  it("lists a file with its download path and a link with its address, for the course's student only", async () => {
    const state = createState();
    const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
    await send(state, `${PLAN}/weeks/2/materials`, {
      method: "POST",
      headers: teacher,
      body: {
        kind: "literature",
        title: "Izmišljeni članak",
        fileName: null,
        fileBase64: null,
        url: LINK,
      },
    });
    const file = await send(state, `${PLAN}/weeks/1/materials`, {
      method: "POST",
      headers: teacher,
      body: {
        kind: "presentation",
        title: "Izmišljena predavanja",
        fileName: "uvod.pdf",
        fileBase64: Buffer.from("%PDF-1.4\nizmisljeno", "latin1").toString("base64"),
        url: null,
      },
    });
    expect(file.status).toBe(200);

    const student = await signIn(state, "student");
    const read = await send(state, LIST, { headers: { ...student, ...ORIGIN } });
    expect(read.status).toBe(200);
    expect(contractProblems("student.materials.list.get", read)).toEqual([]);
    const course = (read.json as List).courses.find((c) => c.courseId === IDS.course);
    // Week 1 (the file) comes before week 2 (the link), whatever the order of upload.
    expect(course?.materials.map((m) => m.url)).toEqual([
      `/api/v1/courses/${IDS.course}/weekly-plan/materials/${course?.materials[0]?.materialId}`,
      LINK,
    ]);
    const download = await send(state, course!.materials[0]!.url, {
      headers: { ...student, ...ORIGIN },
    });
    expect(download.status).toBe(200);

    for (const who of ["nastavnik", "student-2"] as const) {
      const other = await send(state, LIST, {
        headers: { ...(await signIn(state, who)), ...ORIGIN },
      });
      expect(other.status).toBe(200);
      expect((other.json as List).courses.map((c) => c.courseId)).not.toContain(IDS.course);
    }
    expect((await send(state, LIST, { headers: ORIGIN })).status).toBe(401);
  });
});
