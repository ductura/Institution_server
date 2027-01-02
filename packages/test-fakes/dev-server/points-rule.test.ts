// OC-9 and OC-45 on the dev fake server: both settings are off at first, the student reads
// the late rule only, and the sum is of the teacher's own marks. Invented data only.
import { expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };

it("adds the teacher's points once the teacher asks for it, and tells the student the late rule", async () => {
  const state = createState();
  const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  const student = { ...(await signIn(state, "student")), ...ORIGIN };
  const put = async (path: string, body: object) => {
    const got = await send(state, `/api/v1/teacher/${path}`, {
      headers: teacher,
      method: "PUT",
      body,
    });
    expect(got.status).toBe(200);
    return got.json;
  };
  const sum = async () => {
    const got = await send(state, `/api/v1/teacher/works/${IDS.document}/points`, {
      headers: teacher,
    });
    expect(contractProblems("teacher.work-points.get", got)).toEqual([]);
    return (got.json as { sum: unknown }).sum;
  };
  const told = async () => {
    const got = await send(state, `/api/v1/student/assignments/${IDS.assignment}/points-rule`, {
      headers: student,
    });
    expect(contractProblems("student.assignment-points-rule.get", got)).toEqual([]);
    return got.json;
  };

  const levels = ["Slabo", "Dobro", "Izvrsno"].map((label) => ({ label, descriptor: "" }));
  await put(`assignments/${IDS.assignment}/rubric`, {
    expectedVersion: 0,
    criteria: ["tema", "izvori"].map((id) => ({ id, title: `Izmišljeno: ${id}`, levels })),
    scale: [{ id: "tema", weight: null, points: [0, 2.5, 5] }],
  });
  await put(`works/${IDS.document}/rubric/tema`, { level: 1, note: null });
  expect(await sum()).toBeNull();
  expect(await told()).toEqual({ lateDeduction: null, lateDeductionSetAt: null });

  const rule = { sumPoints: true, lateDeduction: { kind: "per_day", percent: 10 } };
  const set = await put(`assignments/${IDS.assignment}/points-rule`, rule);
  expect(await put(`assignments/${IDS.assignment}/points-rule`, rule)).toEqual(set);
  expect(await sum()).toEqual({
    rubricVersion: 1,
    points: 2.5,
    max: 5,
    missing: [],
    unscored: ["izvori"],
  });
  expect(await told()).toEqual({
    lateDeduction: rule.lateDeduction,
    lateDeductionSetAt: expect.any(String),
  });
});
