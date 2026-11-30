// FUN-ASISTENT-POVRATNA-SRV2 on the dev fake server: a teacher of the
// assignment's course reads and switches the assistant's feedback on a practice
// assignment, off by default; another assignment is 422, a student and a
// teacher of another course 404. Invented data only.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { contractProblems, send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const URL = `/api/v1/teacher/assignments/${IDS.assignment}/practice-feedback`;

async function setUp(practice: boolean) {
  const state = createState();
  state.assignments.find((a) => a.id === IDS.assignment)!.content.isPractice = practice;
  const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  const student = { ...(await signIn(state, "student")), ...ORIGIN };
  return { state, teacher, student };
}

describe("the teacher's practice feedback switch", () => {
  it("is off by default and keeps what the course teacher sets", async () => {
    const { state, teacher } = await setUp(true);
    const first = await send(state, URL, { headers: teacher });
    expect(first.json).toEqual({ enabled: false });
    expect(contractProblems("teacher.practice-feedback.get", first)).toEqual([]);
    const on = await send(state, URL, { method: "PUT", headers: teacher, body: { enabled: true } });
    expect(on.json).toEqual({ enabled: true });
    expect(contractProblems("teacher.practice-feedback.put", on)).toEqual([]);
    expect((await send(state, URL, { headers: teacher })).json).toEqual({ enabled: true });
    await send(state, URL, { method: "PUT", headers: teacher, body: { enabled: false } });
    expect((await send(state, URL, { headers: teacher })).json).toEqual({ enabled: false });
  });

  it("refuses an assignment that is not a practice one with 422", async () => {
    const { state, teacher } = await setUp(false);
    const read = await send(state, URL, { headers: teacher });
    expect(read.status).toBe(422);
    expect(contractProblems("teacher.practice-feedback.get", read, "invalid_input")).toEqual([]);
    const put = await send(state, URL, {
      method: "PUT",
      headers: teacher,
      body: { enabled: true },
    });
    expect(put.status).toBe(422);
  });

  it("answers 404 to a student of the course and for an unknown assignment", async () => {
    const { state, teacher, student } = await setUp(true);
    expect((await send(state, URL, { headers: student })).status).toBe(404);
    const put = await send(state, URL, {
      method: "PUT",
      headers: student,
      body: { enabled: true },
    });
    expect(put.status).toBe(404);
    expect((await send(state, URL, { headers: teacher })).json).toEqual({ enabled: false });
    const unknown = URL.replace(IDS.assignment, "00000000-0000-4000-8000-0000000000ff");
    expect((await send(state, unknown, { headers: teacher })).status).toBe(404);
  });
});
