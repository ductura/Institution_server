// KOL-SILABUS-SRV on the dev fake server: the course team enters the syllabus, a student of the
// course reads it, nobody else does.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const TEACHER_URL = `/api/v1/teacher/courses/${IDS.course}/syllabus`;
const STUDENT_URL = `/api/v1/student/courses/${IDS.course}/syllabus`;
const EMPTY = { summary: null, outcomes: [], units: [], gradingNote: null };
const SYLLABUS = {
  summary: "Izmišljeni sažetak.",
  outcomes: ["Izmišljeni ishod 1.", "Izmišljeni ishod 2."],
  units: [
    { title: "Uvod", week: 1, hours: 2, description: "Izmišljeni opis." },
    { title: "Nastavak", week: null, hours: null, description: null },
  ],
  gradingNote: "Vidi „Kako se polaže”.",
};

async function setUp() {
  const state = createState();
  const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  const student = await signIn(state, "student");
  return { state, teacher, student };
}

describe("syllabus of a course", () => {
  it("is null at first, then what the teacher put, for the teacher and the student", async () => {
    const { state, teacher, student } = await setUp();
    const first = await send(state, STUDENT_URL, { headers: student });
    expect(contractProblems("student.course-syllabus.get", first)).toEqual([]);
    expect(first.json).toEqual({ courseId: IDS.course, syllabus: null });

    const put = await send(state, TEACHER_URL, { method: "PUT", headers: teacher, body: SYLLABUS });
    expect(put.status).toBe(200);
    expect(contractProblems("teacher.course-syllabus.put", put)).toEqual([]);
    const saved = (put.json as { syllabus: Record<string, unknown> }).syllabus;
    expect(saved.outcomes).toEqual(SYLLABUS.outcomes);
    expect(saved.source).toBe("teacher");
    expect(saved.enteredByRole).toBe("holder");

    const read = await send(state, TEACHER_URL, { headers: teacher });
    expect(contractProblems("teacher.course-syllabus.get", read)).toEqual([]);
    expect(read.json).toEqual(put.json);
    const seen = await send(state, STUDENT_URL, { headers: student });
    expect(contractProblems("student.course-syllabus.get", seen)).toEqual([]);
    expect(seen.json).toEqual(put.json);
  });

  it("an empty syllabus removes it", async () => {
    const { state, teacher } = await setUp();
    await send(state, TEACHER_URL, { method: "PUT", headers: teacher, body: SYLLABUS });
    const cleared = await send(state, TEACHER_URL, {
      method: "PUT",
      headers: teacher,
      body: EMPTY,
    });
    expect(cleared.json).toEqual({ courseId: IDS.course, syllabus: null });
  });

  it("an invalid syllabus is 422", async () => {
    const { state, teacher } = await setUp();
    const bad = await send(state, TEACHER_URL, {
      method: "PUT",
      headers: teacher,
      body: { ...EMPTY, units: [{ title: "x", week: 61, hours: null, description: null }] },
    });
    expect(bad.status).toBe(422);
  });

  it.each([-1, 2001, 1.234])(
    "hours %s outside the bound is 422 and stores nothing",
    async (hours) => {
      const { state, teacher } = await setUp();
      const bad = await send(state, TEACHER_URL, {
        method: "PUT",
        headers: teacher,
        body: { ...EMPTY, units: [{ title: "x", week: 1, hours, description: null }] },
      });
      expect(bad.status).toBe(422);
      const read = await send(state, TEACHER_URL, { headers: teacher });
      expect(read.json).toEqual({ courseId: IDS.course, syllabus: null });
    },
  );

  it("hours on the bound (0, 2000, 1.25) are accepted", async () => {
    const { state, teacher } = await setUp();
    const units = [0, 2000, 1.25].map((hours) => ({
      title: "x",
      week: 1,
      hours,
      description: null,
    }));
    const ok = await send(state, TEACHER_URL, {
      method: "PUT",
      headers: teacher,
      body: { ...EMPTY, units },
    });
    expect(ok.status).toBe(200);
  });

  it("no session is 401; a student cannot use the teacher routes (403); a teacher cannot use the student route (404)", async () => {
    const { state, teacher, student } = await setUp();
    expect((await send(state, TEACHER_URL)).status).toBe(401);
    expect((await send(state, STUDENT_URL)).status).toBe(401);
    expect((await send(state, TEACHER_URL, { headers: student })).status).toBe(403);
    expect((await send(state, STUDENT_URL, { headers: teacher })).status).toBe(404);
  });

  it("an unknown or malformed course is 404; a teacher of only a seminar group is 403", async () => {
    const { state, teacher, student } = await setUp();
    const unknown = "00000000-0000-4000-8000-00000000ffff";
    expect(
      (await send(state, `/api/v1/teacher/courses/${unknown}/syllabus`, { headers: teacher }))
        .status,
    ).toBe(404);
    expect(
      (await send(state, "/api/v1/student/courses/nije-uuid/syllabus", { headers: student }))
        .status,
    ).toBe(404);
    const groupOnly = { ...(await signIn(state, "nastavnik-2")), ...ORIGIN };
    expect((await send(state, TEACHER_URL, { headers: groupOnly })).status).toBe(403);
    expect(
      (await send(state, TEACHER_URL, { method: "PUT", headers: groupOnly, body: SYLLABUS }))
        .status,
    ).toBe(403);
  });
});
