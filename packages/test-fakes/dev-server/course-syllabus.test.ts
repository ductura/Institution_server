// KOL-SILABUS-SRV on the dev fake server: the course team enters the syllabus, a student of the
// course reads it, nobody else does.
import { afterEach, describe, expect, it, vi } from "vitest";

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

  describe("as the database does", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    const syllabusOf = (json: unknown) =>
      (json as { syllabus: { enteredAt: string; enteredByRole: string } | null }).syllabus;

    it("the same syllabus again keeps who entered it and when; a changed one does not", async () => {
      const { state, teacher } = await setUp();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-01T10:00:00.000Z"));
      const first = await send(state, TEACHER_URL, {
        method: "PUT",
        headers: teacher,
        body: SYLLABUS,
      });
      vi.setSystemTime(new Date("2026-12-02T10:00:00.000Z"));
      const again = await send(state, TEACHER_URL, {
        method: "PUT",
        headers: teacher,
        body: SYLLABUS,
      });
      expect(again.json).toEqual(first.json);
      expect(syllabusOf(again.json)?.enteredAt).toBe("2026-12-01T10:00:00.000Z");

      const changed = await send(state, TEACHER_URL, {
        method: "PUT",
        headers: teacher,
        body: { ...SYLLABUS, summary: "Drugi izmišljeni sažetak." },
      });
      expect(syllabusOf(changed.json)?.enteredAt).toBe("2026-12-02T10:00:00.000Z");
    });

    it("a reset of the fake state forgets every syllabus", async () => {
      const { state, teacher, student } = await setUp();
      await send(state, TEACHER_URL, { method: "PUT", headers: teacher, body: SYLLABUS });
      expect((await send(state, "/__lazni/ponovno", { method: "POST" })).status).toBe(200);
      const headers = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
      const read = await send(state, TEACHER_URL, { headers });
      expect(read.json).toEqual({ courseId: IDS.course, syllabus: null });
      const studentAgain = await signIn(state, "student");
      expect((await send(state, STUDENT_URL, { headers: studentAgain })).json).toEqual({
        courseId: IDS.course,
        syllabus: null,
      });
      expect(student).toBeDefined();
    });

    const put = (
      state: ReturnType<typeof createState>,
      headers: Record<string, string>,
      body: unknown,
    ) => send(state, TEACHER_URL, { method: "PUT", headers, body });

    it.each([
      ["summary with a zero-width space", { summary: "a\u200Bb" }],
      ["grading note with a bidirectional mark", { gradingNote: "a\u202Eb" }],
      ["summary with a control character", { summary: "a\u0007b" }],
      ["summary of blanks only", { summary: "  \n\u3000 " }],
      ["summary of 2001 code units", { summary: "a".repeat(2001) }],
      ["outcome with a zero-width space", { outcomes: ["a\u200Bb"] }],
      ["outcome of 501 code units", { outcomes: ["a".repeat(501)] }],
      [
        "unit title with a line break",
        { units: [{ title: "a\nb", week: 1, hours: null, description: null }] },
      ],
      [
        "unit title of 201 code units",
        { units: [{ title: "a".repeat(201), week: 1, hours: null, description: null }] },
      ],
      [
        "unit description with a zero-width space",
        { units: [{ title: "x", week: 1, hours: null, description: "a\u200Bb" }] },
      ],
    ])("%s is 422 and stores nothing", async (_name, patch) => {
      const { state, teacher } = await setUp();
      const bad = await put(state, teacher, { ...EMPTY, ...patch });
      expect(bad.status).toBe(422);
      const read = await send(state, TEACHER_URL, { headers: teacher });
      expect(read.json).toEqual({ courseId: IDS.course, syllabus: null });
    });

    it("a line break in a summary and a text on the limit are accepted; an emoji counts as two code units", async () => {
      const { state, teacher } = await setUp();
      const ok = await put(state, teacher, {
        ...EMPTY,
        summary: "Red 1\nRed 2",
        outcomes: ["a".repeat(500)],
        units: [{ title: "a".repeat(200), week: 1, hours: null, description: "a".repeat(2000) }],
      });
      expect(ok.status).toBe(200);
      const wide = await put(state, teacher, { ...EMPTY, outcomes: ["\u{1F600}".repeat(251)] });
      expect(wide.status).toBe(422);
    });
  });
});
