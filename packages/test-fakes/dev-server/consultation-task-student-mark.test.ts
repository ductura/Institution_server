// IDE-R19-SRV on the dev fake server, as collaboration.mark_consultation_task_by_student: only
// the student of the work marks, the teacher reads it, and neither mark moves the other. Every
// value is invented.
import { describe, expect, it } from "vitest";

import { createState, IDS } from "./index.ts";
import { send, signIn } from "./testing.ts";

const ORIGIN = { origin: "http://127.0.0.1:4010", "sec-fetch-site": "same-origin" };
const WORK = `/api/v1/works/${IDS.document}`;
const MARKS = `${WORK}/consultation-task-student-marks`;

async function withTask() {
  const state = createState();
  const student = { ...(await signIn(state, "student")), ...ORIGIN };
  const teacher = { ...(await signIn(state, "nastavnik")), ...ORIGIN };
  state.works.find((w) => w.documentId === IDS.document)!.revision = 1;
  const post = (headers: typeof student, path: string, body: object) =>
    send(state, `${WORK}/${path}`, { method: "POST", headers, body });
  const record = await post(teacher, "consultation-records", {
    heldOn: "2026-11-18",
    revision: 1,
    topic: "Tema",
    agreement: "",
  });
  const task = await post(
    teacher,
    `consultation-records/${(record.json as { id: string }).id}/tasks`,
    { text: "Dogovoreni zadatak." },
  );
  expect(task.status).toBe(201);
  const taskId = (task.json as { id: string }).id;
  return { state, student, teacher, post, taskId };
}

describe("the student's own mark of an agreed task", () => {
  it("is the student's alone to write, and both sides read the same", async () => {
    const { state, student, teacher, post, taskId } = await withTask();
    const path = `consultation-tasks/${taskId}/student-mark`;
    const never = { taskId, done: false, markedAt: null, markedBy: null };
    expect((await post(teacher, path, { done: true })).status).toBe(404);
    const other = { ...(await signIn(state, "student-2")), ...ORIGIN };
    expect((await post(other, path, { done: true })).status).toBe(404);
    expect((await send(state, MARKS, { headers: other })).status).toBe(404);
    expect((await send(state, MARKS, { headers: teacher })).json).toEqual({ marks: [never] });

    const marked = await post(student, path, { done: true });
    expect(marked.status).toBe(200);
    expect(marked.json).toMatchObject({ taskId, done: true });
    expect((marked.json as { markedBy: unknown }).markedBy).not.toBeNull();
    for (const headers of [student, teacher]) {
      expect((await send(state, MARKS, { headers })).json).toEqual({ marks: [marked.json] });
    }
    const tasks = await send(state, `${WORK}/consultation-tasks`, { headers: student });
    expect(tasks.json).toMatchObject({ tasks: [{ id: taskId, done: false, markedAt: null }] });
  });

  it("keeps the name from the teacher while the assignment hides the names", async () => {
    const { state, student, teacher, post, taskId } = await withTask();
    const marked = await post(student, `consultation-tasks/${taskId}/student-mark`, { done: true });
    const hidden = await send(
      state,
      `/api/v1/teacher/assignments/${IDS.assignment}/anonymous-grading`,
      { method: "PUT", headers: teacher, body: { enabled: true } },
    );
    expect(hidden.status).toBe(200);
    expect((await send(state, MARKS, { headers: teacher })).json).toEqual({
      marks: [{ ...(marked.json as object), markedBy: null }],
    });
    expect((await send(state, MARKS, { headers: student })).json).toEqual({
      marks: [marked.json],
    });
  });
});
