// KOL-SRV-PRAVILA on the dev fake server: the course teacher reads and replaces how the course is
// passed; empty rules remove them, invalid rules are 422, a student is 403, an unknown course 404.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const URL = `/api/v1/teacher/courses/${IDS.course}/passing-rules`;
const EMPTY = {
  elements: [],
  passThreshold: null,
  passThresholdUnit: null,
  signatureCondition: null,
  examCondition: null,
  partialValidity: null,
  gradeScale: [],
};
const RULES = {
  ...EMPTY,
  elements: [
    {
      name: "Izmišljeni kolokvij",
      points: 40,
      sharePercent: 40,
      threshold: 20,
      thresholdUnit: "points",
      week: 8,
      date: null,
    },
  ],
  passThreshold: 50,
  passThresholdUnit: "percent",
  gradeScale: [{ grade: "5", minPoints: 90 }],
};

async function setUp() {
  const state = createState();
  const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  return { state, teacher };
}

describe("passing rules of a course", () => {
  it("are null at first, then what the teacher put", async () => {
    const { state, teacher } = await setUp();
    const first = await send(state, URL, { headers: teacher });
    expect(first.status).toBe(200);
    expect(contractProblems("teacher.course-passing-rules.get", first)).toEqual([]);
    expect(first.json).toEqual({ courseId: IDS.course, passingRules: null });

    const put = await send(state, URL, { method: "PUT", headers: teacher, body: RULES });
    expect(put.status).toBe(200);
    expect(contractProblems("teacher.course-passing-rules.put", put)).toEqual([]);
    const rules = (put.json as { passingRules: Record<string, unknown> }).passingRules;
    expect(rules.passThreshold).toEqual({ value: 50, unit: "percent" });
    expect(rules.enteredByRole).toBe("holder");
    expect(typeof rules.enteredAt).toBe("string");
    expect((rules.elements as { threshold: unknown }[])[0]?.threshold).toEqual({
      value: 20,
      unit: "points",
    });

    const read = await send(state, URL, { headers: teacher });
    expect(contractProblems("teacher.course-passing-rules.get", read)).toEqual([]);
    expect(read.json).toEqual(put.json);
  });

  it("empty rules remove the rules", async () => {
    const { state, teacher } = await setUp();
    await send(state, URL, { method: "PUT", headers: teacher, body: RULES });
    const cleared = await send(state, URL, { method: "PUT", headers: teacher, body: EMPTY });
    expect(cleared.status).toBe(200);
    expect(cleared.json).toEqual({ courseId: IDS.course, passingRules: null });
    expect((await send(state, URL, { headers: teacher })).json).toEqual(cleared.json);
  });

  it("invalid rules are 422", async () => {
    const { state, teacher } = await setUp();
    const bad = await send(state, URL, {
      method: "PUT",
      headers: teacher,
      body: { ...EMPTY, passThresholdUnit: "grade" },
    });
    expect(bad.status).toBe(422);
    expect((bad.json as { error: string }).error).toBe("invalid_input");
  });

  it("no session is 401, a student 403, an unknown or malformed course 404", async () => {
    const { state, teacher } = await setUp();
    expect((await send(state, URL)).status).toBe(401);
    const student = await signIn(state, "student");
    expect((await send(state, URL, { headers: student })).status).toBe(403);
    const unknown = "00000000-0000-4000-8000-00000000ffff";
    const base = "/api/v1/teacher/courses";
    expect(
      (await send(state, `${base}/${unknown}/passing-rules`, { headers: teacher })).status,
    ).toBe(404);
    expect(
      (await send(state, `${base}/nije-uuid/passing-rules`, { headers: teacher })).status,
    ).toBe(404);
  });

  it("a teacher of only a seminar group is 403; a teacher of the course itself writes", async () => {
    const { state } = await setUp();
    const groupOnly = { ...(await signIn(state, "nastavnik-2")), ...ORIGIN };
    expect((await send(state, URL, { headers: groupOnly })).status).toBe(403);
    const refused = await send(state, URL, { method: "PUT", headers: groupOnly, body: RULES });
    expect(refused.status).toBe(403);
    expect((await send(state, URL, { headers: groupOnly })).status).toBe(403);

    const course = state.courses.find((c) => c.id === IDS.course);
    if (course === undefined) throw new Error("no course");
    course.teacherIds = [IDS.teacher2];
    const put = await send(state, URL, { method: "PUT", headers: groupOnly, body: RULES });
    expect(put.status).toBe(200);
    expect(contractProblems("teacher.course-passing-rules.put", put)).toEqual([]);
  });

  it("a student of the course reads on the course page what the teacher saved", async () => {
    const { state, teacher } = await setUp();
    const student = await signIn(state, "student");
    const PAGE = `/api/v1/student/courses/${IDS.course}`;
    const put = await send(state, URL, { method: "PUT", headers: teacher, body: RULES });
    const saved = (put.json as { passingRules: unknown }).passingRules;
    expect(saved).not.toBeNull();

    const page = await send(state, PAGE, { headers: student });
    expect(page.status).toBe(200);
    expect(contractProblems("student.course.get", page)).toEqual([]);
    expect((page.json as { passingRules: unknown }).passingRules).toEqual(saved);

    await send(state, URL, { method: "PUT", headers: teacher, body: EMPTY });
    const cleared = await send(state, PAGE, { headers: student });
    expect((cleared.json as { passingRules: unknown }).passingRules).toBeNull();
  });
});
